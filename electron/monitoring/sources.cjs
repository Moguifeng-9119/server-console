const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loopbackJSON } = require('../ssh-http.cjs');
const { readObservation, readEvents, readHistory, readUsage } = require('./collector-protocol.cjs');

function endpoint(server) {
  return crypto.createHash('sha256').update(JSON.stringify([server.host, server.port || 22, server.username, server.proxyJump || ''])).digest('hex');
}
const validId = (value) => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
const validToken = (value) => typeof value === 'string' && /^[!-~]{32,512}$/.test(value);
const toQuery = (values) => new URLSearchParams(values).toString();

class MonitoringSources {
  constructor({ directory, getServers, getConnection, credentials, onChange = (_id) => {}, onSample = (_sample, _resources) => {},
    request = loopbackJSON, now = Date.now, onError = (_error) => {} }) {
    this.file = path.join(directory, 'monitoring-sources.json'); this.getServers = getServers;
    this.getConnection = getConnection; this.credentials = credentials; this.onChange = onChange;
    this.onSample = onSample; this.http = request; this.now = now; this.onError = onError;
    this.sources = new Map(); this.saving = new Set(); this.closed = false;
  }
  init() {
    if (!fs.existsSync(this.file)) return this;
    try { this.read(); }
    catch {
      // Loading half the map or defaulting to direct SSH could send duplicate alerts.
      // Keep each existing host paused until the user chooses its source.
      this.backupRequired = true;
      this.sources.clear();
      for (const { id } of this.getServers()) this.sources.set(id, { serverId: id, unresolved: true, due: 0 });
      this.onError(new Error('Could not load monitoring sources. Select a source for each server.'));
    }
    return this;
  }
  read() {
    const config = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (config?.version !== 1 || !Array.isArray(config.sources)) throw new Error('Invalid monitoring configuration');
    for (const value of config.sources) {
      const { serverId, gatewayId, remoteId, port, target, gateway, sealed } = value;
      if (value.unresolved === true && validId(serverId) && !this.sources.has(serverId)) {
        this.sources.set(serverId, { serverId, unresolved: true, due: 0 });
        continue;
      }
      if (!validId(serverId) || !validId(gatewayId) || !validId(remoteId) || this.sources.has(serverId) ||
          !Number.isInteger(port) || port < 1 || port > 65535 || typeof sealed !== 'string') throw new Error('Invalid collector mapping');
      const token = sealed.startsWith('enc:') ? this.credentials.decrypt(sealed) : '';
      this.sources.set(serverId, { serverId, gatewayId, remoteId, port, target, gateway, sealed, token, due: 0 });
    }
  }
  server(id) {
    const server = this.getServers().find((s) => s.id === id);
    if (!server) throw new Error('Unknown SSH server');
    return server;
  }
  validate(source) {
    if (this.closed) throw new Error('Monitoring closed');
    if (source.unresolved) throw new Error('Select a monitoring source');
    if (endpoint(this.server(source.serverId)) !== source.target || endpoint(this.server(source.gatewayId)) !== source.gateway) {
      throw new Error('SSH endpoint changed. Confirm the mapping again.');
    }
    if (!validToken(source.token)) throw new Error('A new collector token is required');
  }
  uses(id) { return this.sources.has(id); }
  has(id) { return this.uses(id) || [...this.sources.values()].some((source) => source.gatewayId === id); }
  info(id) {
    this.server(id);
    const sessionOnly = !this.credentials.encryptionAvailable(), source = this.sources.get(id);
    if (source?.unresolved) return { mode: 'ssh', serverId: id, sessionOnly, unresolved: true };
    if (!source) return { mode: 'ssh', serverId: id, sessionOnly };
    const { serverId, gatewayId, remoteId, port, observation, token, error } = source;
    let valid = true;
    try { this.validate(source); } catch { valid = false; }
    return { mode: 'headless', serverId, gatewayId, remoteId, port, configured: valid && !!token, sessionOnly, error: error || '',
      alertsManaged: !!observation?.alertsManaged, lastAt: observation?.snapshot.collectedAt, intervalMs: observation?.intervalMs };
  }
  write(next) {
    const sources = [...next.values()].map(({ serverId, gatewayId, remoteId, port, target, gateway, sealed, unresolved }) =>
      ({ serverId, gatewayId, remoteId, port, target, gateway, sealed, unresolved }));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.backupRequired) {
      fs.copyFileSync(this.file, this.file + '.unreadable-' + crypto.randomUUID(), fs.constants.COPYFILE_EXCL);
      this.backupRequired = false;
    }
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ version: 1, sources }), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
    this.sources = next;
  }
  async fetch(source, route, query = {}, probe = false) {
    this.validate(source);
    const connection = await this.getConnection(source.gatewayId);
    this.validate(source);
    if (!probe && this.sources.get(source.serverId) !== source) throw new Error('Monitoring source changed');
    const path = route + '?' + toQuery({ ...query, serverId: source.remoteId });
    const data = await this.http(connection, { port: source.port, token: source.token, path, limit: 4 * 1024 * 1024 });
    this.validate(source);
    if (!probe && this.sources.get(source.serverId) !== source) throw new Error('Monitoring source changed');
    return data;
  }
  async save(input) {
    const { serverId, mode, gatewayId, remoteId } = input;
    if (!validId(serverId) || !['headless', 'ssh'].includes(mode)) throw new Error('Invalid monitoring source');
    const target = endpoint(this.server(serverId));
    if (this.closed || this.saving.has(serverId)) throw new Error('Monitoring settings busy');
    this.saving.add(serverId);
    try {
      if (mode === 'ssh') {
        if (this.uses(serverId)) {
          const next = new Map(this.sources); next.delete(serverId); this.write(next); this.onChange(serverId);
        }
        return this.info(serverId);
      }
      const port = Number(input.port ?? 9187);
      if (!validId(remoteId) || !validId(gatewayId) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid collector port or ID');
      const previous = this.sources.get(serverId), gateway = endpoint(this.server(gatewayId));
      const same = previous && previous.port === port && previous.remoteId === remoteId && previous.gatewayId === gatewayId &&
        previous.target === target && previous.gateway === gateway;
      const token = input.token || (same && previous.token);
      if (!require('../generated/schema.js').collectorSchema.safeParse({ gatewayId, remoteId, port, token }).success) {
        throw new Error('A valid collector token is required');
      }
      await this.credentials.beforeEncrypt?.();
      const source = { serverId, gatewayId, remoteId, port, target, gateway, token, sealed: '', due: 0 };
      const response = await this.fetch(source, '/api/v1/observation', {}, true);
      const observation = readObservation(response, source, this.now());
      if ([...this.sources.values()].some((item) => item.serverId !== serverId && item.gateway === gateway && item.remoteId === remoteId && item.port === port)) {
        throw new Error('This collector target already belongs to another server');
      }
      source.sealed = same && previous.sealed && token === previous.token ? previous.sealed : this.credentials.encrypt(token);
      if (!source.sealed && previous?.sealed) throw new Error('Unlock secure storage before replacing the collector token');
      const next = new Map(this.sources); next.set(serverId, source);
      this.write(next);
      this.onChange(serverId);
      this.apply(source, observation);
      return this.info(serverId);
    } finally { this.saving.delete(serverId); }
  }
  apply(source, observation) {
    const previous = source.observation;
    if (previous && observation.rawTime < previous.rawTime) throw new Error('Collector sample time moved backwards');
    source.due = this.now() + Math.max(2500, Math.floor(observation.intervalMs / 2));
    source.observation = observation;
    const changed = source.error || previous?.rawTime !== observation.rawTime || previous?.alertsManaged !== observation.alertsManaged || previous?.snapshot.monitoring.storageError !== observation.snapshot.monitoring.storageError;
    source.error = ''; source.failures = 0;
    if (changed) this.onSample(observation.snapshot, observation.resources);
  }
  async poll(source) {
    if (source.busy || this.closed) return;
    source.busy = true;
    try {
      const result = await this.fetch(source, '/api/v1/observation');
      if (this.closed || this.sources.get(source.serverId) !== source) return;
      this.apply(source, readObservation(result, source, this.now()));
    } catch (error) {
      if (this.closed || this.sources.get(source.serverId) !== source) return;
      source.failures = (source.failures || 0) + 1;
      source.due = this.now() + Math.min(60000, 5000 * 2 ** Math.min(4, source.failures - 1));
      const message = String(error.message || 'Collector unavailable').split(source.token || '\0').join('[REDACTED]').slice(0, 300);
      if (source.error !== message) {
        source.error = message;
        this.onSample({ id: source.serverId, status: 'timeout', error: message, collectedAt: this.now(), gpus: [], processes: [],
          laneTimestamps: {}, gpuProcessesAvailable: false, monitoring: { mode: 'headless', sourceError: true,
            alertsManaged: true, effectiveIntervalMs: source.observation?.intervalMs || 10000 } }, null);
      }
    } finally { source.busy = false; }
  }
  tick() {
    let slots = 4 - [...this.sources.values()].filter((item) => item.busy).length;
    for (const source of [...this.sources.values()].sort((a, b) => a.due - b.due)) {
      if (slots < 1 || source.due > this.now()) break;
      if (source.busy) continue;
      slots--; void this.poll(source).catch(this.onError);
    }
  }
  start() {
    this.timer = setInterval(() => this.tick(), 500); this.timer.unref(); this.tick();
  }
  close() { this.closed = true; clearInterval(this.timer); }
  async history(query, local) {
    const { serverId, device, metric, rangeMs, end } = query;
    const source = this.sources.get(serverId);
    if (!source) {
      const result = await local(query);
      if (this.uses(serverId)) throw new Error('Monitoring source changed');
      return result;
    }
    const params = { device: device || 'all', metric: metric || 'util', rangeMs };
    if (end != null) params['end'] = end;
    return readHistory(await this.fetch(source, '/api/history', params), rangeMs, end);
  }
  async events(serverId) {
    const source = this.sources.get(serverId);
    return source ? readEvents(await this.fetch(source, '/api/events'), source) : [];
  }
  deliveries(serverId = '') {
    const values = [];
    for (const source of this.sources.values()) {
      if ((!serverId || source.serverId === serverId) && source.observation) values.push(...source.observation.events);
    }
    return values;
  }
  resources(serverId) {
    const source = this.sources.get(serverId);
    if (source?.error || !source?.observation?.resources) throw new Error('Collector resource sample unavailable');
    return source.observation.resources;
  }
  async usage(rangeDays, local) {
    const servers = this.getServers(), selected = new Map(this.sources);
    const identities = servers.map((server) => [server.id, server.name]);
    const labels = new Map(servers.map((s) => [s.id, servers.filter((item) => item.name === s.name).length > 1 ? s.name + ' (' + s.id + ')' : s.name || s.id]));
    const rows = await local({ servers: servers.filter((s) => !selected.has(s.id)).map((s) => ({ id: s.id, name: labels.get(s.id) })), rangeDays });
    const merged = new Map(rows.map((row) => [row.user, row]));
    for (const [serverId, source] of selected) {
      const data = readUsage(await this.fetch(source, '/api/usage', { rangeDays }));
      for (const { user, totalMinutes } of data) {
        const row = merged.get(user) || { user, totalMinutes: 0, byServer: {} };
        row.totalMinutes += totalMinutes;
        row.byServer = { ...row.byServer, [labels.get(serverId)]: totalMinutes };
        merged.set(user, row);
      }
    }
    if (JSON.stringify(identities) !== JSON.stringify(this.getServers().map((s) => [s.id, s.name])) ||
        this.sources.size !== selected.size || [...selected].some(([id, source]) => this.sources.get(id) !== source)) {
      throw new Error('Monitoring source changed');
    }
    return [...merged.values()].sort((a, b) => b.totalMinutes - a.totalMinutes);
  }
}
module.exports = { MonitoringSources };
