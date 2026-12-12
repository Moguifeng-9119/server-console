const lang = require('./lang.cjs');
const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { StateFile, records } = require('./state-file.cjs');

const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;
const validText = (value) => typeof value === 'string' && value.length > 0 && !/[\s\0]/.test(value);
const validRules = (rules) => records(rules) && new Set(rules.map((rule) => rule.id)).size === rules.length &&
  rules.every((r) => validText(r.id) && validText(r.serverId) && validText(r.remoteHost) &&
    validPort(r.localPort) && validPort(r.remotePort) && typeof r.enabled === 'boolean');

function openChannel(client, rule, socket) {
  socket.on('error', () => socket.destroy());
  try {
    client.forwardOut('127.0.0.1', 0, rule.remoteHost, rule.remotePort, (err, stream) => {
      if (err || !stream) { socket.destroy(); return; }
      stream.on('error', () => socket.destroy());
      if (socket.destroyed) { stream.destroy(); return; }
      stream.once('close', () => socket.destroy());
      socket.once('close', () => stream.destroy());
      stream.pipe(socket).pipe(stream);
    });
  } catch {
    // A pooled SSH client may close between accepting a socket and forwardOut.
    socket.destroy();
  }
}

class ForwardingManager {
  constructor({ dataDir, getConn, onChange }) {
    this.dataDir = dataDir;
    this.getConn = getConn;
    this.onChange = onChange || (() => {});
    this.stateFile = new StateFile(path.join(dataDir, 'forwardings.json'));
    this.rules = this.stateFile.load(validRules) || [];
    this.servers = new Map();
    this.sockets = new Map();
    this.clientWatchers = new WeakMap();
    this.generations = new Map();
    this.listenerQueues = new Map();
    this.status = new Map();
    this.errors = new Map();
  }

  list() {
    return this.rules.map((rule) => ({
      ...rule, status: this.status.get(rule.id) || 'stopped', error: this.errors.get(rule.id) || '',
    }));
  }

  _save(rules) {
    this.stateFile.write(rules);
    this.rules = rules;
  }

  _enabled(id, enabled) {
    const rule = this.rules.find((r) => r.id === id);
    if (rule && rule.enabled !== enabled) this._save(this.rules.map((r) => r.id === id ? { ...r, enabled } : r));
  }

  _status(id, status, error = '') {
    this.status.set(id, status);
    if (error) this.errors.set(id, error);
    else this.errors.delete(id);
    this.onChange(this.list());
  }

  _invalidate(id) {
    const token = Symbol();
    this.generations.set(id, token);
    return token;
  }

  _current(id, token) { return this.generations.get(id) === token; }

  // Only serialize local listener operations. A stalled SSH handshake must not block Stop.
  async _withListenerLock(id, operation) {
    const previous = this.listenerQueues.get(id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(operation);
    this.listenerQueues.set(id, pending);
    try { return await pending; }
    finally { if (this.listenerQueues.get(id) === pending) this.listenerQueues.delete(id); }
  }

  async upsert(rule) {
    const id = rule.id || 'fw_' + randomUUID();
    const clean = {
      id, serverId: rule.serverId, localPort: rule.localPort,
      remoteHost: rule.remoteHost || '127.0.0.1', remotePort: rule.remotePort,
      // New or edited rules are resumable only after the local bind succeeds.
      enabled: false,
    };
    if (!validPort(clean.localPort) || !validPort(clean.remotePort)) throw new Error(lang.t('portInvalid'));
    if (!validRules([clean])) throw new Error(lang.t('invalidConfig', { detail: lang.t('settings.portForward') }));
    const duplicate = this.rules.find((r) => r.id !== id && r.localPort === clean.localPort &&
      r.serverId === clean.serverId && r.remoteHost === clean.remoteHost && r.remotePort === clean.remotePort);
    if (duplicate) throw new Error(lang.t('settings.fwDuplicate'));
    const list = this.rules.slice();
    const index = list.findIndex((r) => r.id === id);
    if (index >= 0) list[index] = clean;
    else list.push(clean);
    this._save(list);
    const applied = rule.enabled ? await this.start(clean) : await this.stop(id);
    return applied ? id : null;
  }

  async remove(id) {
    this._save(this.rules.filter((r) => r.id !== id));
    const token = this._invalidate(id);
    await this._withListenerLock(id, async () => {
      if (!this._current(id, token)) return;
      await this._stopListener(id);
      if (this._current(id, token)) {
        this.generations.delete(id);
        this.status.delete(id);
        this.errors.delete(id);
        this.onChange(this.list());
      }
    });
    return true;
  }

  async start({ id }) {
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) throw new Error(lang.t('serverMissing'));
    const token = this._invalidate(id);
    this._status(id, 'starting');
    try {
      await this._withListenerLock(id, () => this._current(id, token) && this._stopListener(id));
      if (!this._current(id, token)) return false;
      const conn = await this.getConn(rule.serverId);
      if (!this._current(id, token)) return false;
      if (!conn) throw new Error(lang.t('connectionMissing'));
      await conn.connect();
      if (!this._current(id, token)) return false;
      const client = conn.client;
      if (!client) throw new Error(lang.t('clientMissing'));
      return await this._withListenerLock(id, async () => {
        if (!this._current(id, token)) return false;
        if (client !== conn.client) throw new Error(lang.t('connectionMissing'));
        const sockets = new Set();
        const server = net.createServer((socket) => {
          if (!this._current(id, token)) { socket.destroy(); return; }
          sockets.add(socket);
          socket.once('close', () => sockets.delete(socket));
          openChannel(client, rule, socket);
        });
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen({ port: rule.localPort, host: '127.0.0.1' }, () => {
            server.removeListener('error', reject);
            resolve();
          });
        });
        this.servers.set(id, server);
        this.sockets.set(id, sockets);
        if (!this._current(id, token)) { await this._stopListener(id); return false; }
        if (client !== conn.client) throw new Error(lang.t('connectionMissing'));
        const fail = (error) => {
          if (!this._current(id, token) || this.servers.get(id) !== server) return;
          const closing = this._invalidate(id);
          this._status(id, 'error', error.message);
          void this._withListenerLock(id, () => this._current(id, closing) && this._stopListener(id)).catch((closeError) => {
            if (this._current(id, closing)) this._status(id, 'error', closeError.message);
          });
        };
        server.on('error', fail);
        this._watchClient(client, server, () => fail(new Error(lang.t('connectionMissing'))));
        this._enabled(id, true);
        this._status(id, 'listening');
        return true;
      });
    } catch (error) {
      if (!this._current(id, token)) return false;
      await this._withListenerLock(id, () => this._current(id, token) && this._stopListener(id));
      if (!this._current(id, token)) return false;
      this._status(id, 'error', error.message);
      throw error;
    }
  }

  // Several rules can share one SSH connection. Subscribe once per client.
  _watchClient(client, server, onClose) {
    if (!client.once) return;
    let watcher = this.clientWatchers.get(client);
    if (!watcher) {
      const listeners = new Set();
      watcher = { listeners, close: () => { for (const notify of listeners) notify(); } };
      this.clientWatchers.set(client, watcher);
      client.once('close', watcher.close);
    }
    watcher.listeners.add(onClose);
    server.once('close', () => {
      watcher.listeners.delete(onClose);
      if (!watcher.listeners.size) {
        client.removeListener('close', watcher.close);
        this.clientWatchers.delete(client);
      }
    });
  }

  async stop(id) {
    const token = this._invalidate(id);
    let failure;
    try { this._enabled(id, false); } catch (error) { failure = error; }
    // Even an unwritable profile must not leave the requested listener running.
    await this._withListenerLock(id, () => this._current(id, token) && this._stopListener(id));
    if (!this._current(id, token)) return false;
    if (failure) {
      this._status(id, 'error', failure.message);
      throw failure;
    }
    this._status(id, 'stopped');
    return true;
  }

  async _stopListener(id) {
    const server = this.servers.get(id);
    if (!server) return;
    this.servers.delete(id);
    const sockets = this.sockets.get(id);
    this.sockets.delete(id);
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const socket of sockets || []) socket.destroy();
    await closed;
  }

  async startAll() {
    for (const rule of this.rules) {
      // A preceding connection may have been slow. Skip rules changed meanwhile.
      if (!rule.enabled || this.generations.has(rule.id) || !this.rules.includes(rule)) continue;
      try { await this.start(rule); }
      catch { /* start already published the per-rule error */ }
    }
  }
}

module.exports = { ForwardingManager };
