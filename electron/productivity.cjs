const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const credentials = require('./store.cjs');
const { StateFile, validProductivity } = require('./state-file.cjs');
const { ConfigurationTransaction } = require('./configuration-transaction.cjs');
const { workbenchItem, mergeItems } = require('./workbench-items.cjs');

const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
const cleanText = (value, limit = 4096) => String(value ?? '').replace(/\0/g, '').slice(0, limit);
const validId = (value) => { const id = String(value || ''); if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid item ID'); return id; };
const jobId = (value) => { const id = String(value || ''); if (!/^\d{1,15}(?:_\d{1,10})?$/.test(id)) throw new Error('Invalid Slurm job ID'); return id; };
function remotePath(value) {
  if (!require('./generated/schema.js').absoluteRemotePath.safeParse(value).success) throw new Error('An absolute remote path is required');
  return value;
}
function workspaceRecord(value, now, imported = false) {
  const result = require('./generated/schema.js').workspaceSchema.safeParse(value);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (field === 'cwd' || field === 'logPath') throw new Error('An absolute remote path is required');
    if (field === 'remotePort' || field === 'localPort') throw new Error('Invalid service port');
    throw new Error('Invalid workspace ' + String(field || 'record'));
  }
  const { id, serverId, name, cwd, ...optional } = result.data;
  if (imported && !id) throw new Error('Missing workspace ID');
  return { id: id || crypto.randomUUID(), serverId, name, cwd, updatedAt: now,
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== '' && field !== undefined)) };
}
function backupList(value, key, limit = 1000) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) throw new Error('Invalid backup collection: ' + key);
  const ids = new Set();
  for (const record of value) {
    if (!record || typeof record.id !== 'string' || ids.has(record.id)) throw new Error('Invalid or duplicate ' + key + ' ID');
    ids.add(validId(record.id));
  }
  return value;
}
const clone = (value) => JSON.parse(JSON.stringify(value));

const { redact } = require('./redaction.cjs');

const publicServer = (server) => Object.fromEntries(['id', 'name', 'host', 'port', 'username', 'authType', 'keyPath', 'sshAlias', 'group', 'tags', 'color', 'notes', 'proxyJump', 'compress'].flatMap((key) => server[key] === undefined ? [] : [[key, redact(server[key], key)]]));
const { webhookUrl, sendWebhook } = require('./webhook.cjs');

class ProductivityManager {
  constructor({ directory, getServers = () => [], getConnection, exportState = () => ({}), importState = /** @type {(state:any)=>Promise<void | (()=>void | Promise<void>)>} */ (async (_state) => {}), now = Date.now, deliver = sendWebhook, onImport = (_result) => {} }) {
    this.file = path.join(directory, 'productivity.json'); this.getServers = getServers; this.getConnection = getConnection;
    this.exportState = exportState; this.importState = importState; this.now = now; this.deliver = deliver;
    this.onImport = onImport;
    this.stateFile = new StateFile(this.file);
    this.importTransaction = new ConfigurationTransaction(directory);
    /** @type {{ version: number, workspaces: any[], importResults: any[], notification: any }} */
    this.data = { version: 1, workspaces: [], importResults: [], notification: { enabled: false, url: '', types: ['rule-triggered', 'rule-recovered', 'gpu-available', 'task-finished', 'task-stopped', 'log-hit', 'training-anomaly'], cooldownMs: 60000, adapter: 'auto' } };
    this.lastDelivered = new Map(); this.dispatching = new Set(); this.closed = false; this.importing = false;
  }
  init() {
    const saved = this.stateFile.load(validProductivity);
    if (saved) {
      if (Array.isArray(saved.workspaces)) this.data.workspaces = saved.workspaces;
      if (Array.isArray(saved.importResults)) this.data.importResults = saved.importResults.slice(0, 20);
      if (saved.notification && typeof saved.notification === 'object') {
        const { url, ...prefs } = saved.notification;
        const sealed = typeof url === 'string' ? url : '';
        let endpoint = '';
        if (sealed) {
          try { endpoint = webhookUrl(credentials.decrypt(sealed)).toString(); }
          catch { this.lockedEndpoint = sealed.startsWith('enc:') ? sealed : ''; }
        }
        this.data.notification = { ...this.data.notification, ...prefs, url: endpoint };
        if (!Array.isArray(prefs.types) && prefs.types !== undefined) this.data.notification.types = [];
        if (sealed.startsWith('enc:') && endpoint) this.savedEndpoint = { sealed, url: endpoint };
        if (sealed && !sealed.startsWith('enc:')) {
          // A legacy hook is migrated once. A failed migration must not prevent startup.
          try { this.persist(); }
          catch { this.stateFile.warning = { file: path.basename(this.file), locked: true }; }
        }
      }
    }
    return this;
  }
  persist(value = this.data) {
    const url = value.notification.url;
    // An unrelated workspace edit must not erase a hook if the keychain is locked.
    const sealed = url ? (this.savedEndpoint?.url === url ? this.savedEndpoint.sealed : credentials.encrypt(url)) : this.lockedEndpoint || '';
    if (url && !sealed && (this.savedEndpoint || this.lockedEndpoint)) throw new Error('Unlock secure storage before replacing this webhook');
    const notification = { ...value.notification, url: sealed };
    this.stateFile.write({ ...value, notification });
    this.savedEndpoint = url && sealed ? { url, sealed } : undefined;
    if (value.notification.url) this.lockedEndpoint = '';
  }
  commit(value) { if (this.importing) throw new Error('Configuration import is in progress'); this.persist(value); this.data = value; }
  close() { this.closed = true; }
  server(id) { if (!this.getServers().some((server) => server.id === id)) throw new Error('Unknown server'); return this.getConnection(id); }
  async exec(id, command) {
    if (this.closed) throw new Error('Productivity manager is closed');
    const connection = await this.server(id), result = await connection.exec(command, 15000);
    if (result.code !== 0 || result.signal) throw new Error(cleanText(redact(result.stderr || 'Remote operation failed'), 1000));
    if (Buffer.byteLength(result.stdout || '') > 2 * 1024 * 1024) throw new Error('Remote result exceeds 2 MiB');
    return result.stdout || '';
  }
  workspaceSave(value) {
    const item = workspaceRecord(value, this.now());
    if (!this.getServers().some((server) => server.id === item.serverId)) throw new Error('Unknown server');
    const workspaces = [...this.data.workspaces], index = workspaces.findIndex((workspace) => workspace.id === item.id);
    if (index >= 0 && workspaces[index].serverId !== item.serverId) throw new Error('Workspace belongs to a different server');
    if (index < 0) { if (workspaces.length >= 1000) throw new Error('Workspace limit reached'); workspaces.push(item); } else workspaces[index] = item;
    this.commit({ ...this.data, workspaces }); return clone(item);
  }
  async diagnostics(serverId) {
    const at = this.now();
    const output = await this.exec(serverId, "printf 'ssh=ok\\n'; for c in nvidia-smi rsync tmux squeue scontrol; do if command -v \"$c\" >/dev/null 2>&1; then printf '%s=available\\n' \"$c\"; else printf '%s=unavailable\\n' \"$c\"; fi; done; if test -r /proc/stat && test -r /proc/meminfo; then printf 'procfs=available\\n'; else printf 'procfs=unavailable\\n'; fi; if test -r /proc/driver/nvidia/version; then printf 'nvidiaDriver=available\\n'; fi; true");
    const checks = Object.fromEntries(output.trim().split(/\r?\n/).filter((line) => /^[A-Za-z-]+=(ok|available|unavailable)$/.test(line)).map((line) => line.split('=')));
    checks.sftp = 'unknown';
    const connection = await this.server(serverId);
    try { if (typeof connection.sftp === 'function') { await connection.sftp(); checks.sftp = 'available'; } } catch { checks.sftp = 'unavailable'; }
    return { serverId, at, elapsedMs: this.now() - at, checks, writesPerformed: false };
  }
  async slurmJobs(serverId) {
    const output = await this.exec(serverId, "command -v squeue >/dev/null 2>&1 || { printf '__SC_UNAVAILABLE__'; exit 0; }; squeue -h -o '%i|%j|%u|%T|%M|%l|%D|%R'");
    if (output.trim() === '__SC_UNAVAILABLE__') return { available: false, jobs: [] };
    return { available: true, jobs: output.trim().split(/\r?\n/).filter(Boolean).slice(0, 1000).map((line) => { const fields = line.split('|'); return { id: fields[0], name: fields[1], user: fields[2], state: fields[3], elapsed: fields[4], timeLimit: fields[5], nodes: fields[6], reason: fields.slice(7).join('|') }; }) };
  }
  async slurmDetail(serverId, id) {
    id = jobId(id);
    const output = await this.exec(serverId, 'scontrol show job -o ' + quote(id));
    const fields = Object.fromEntries([...output.matchAll(/(?:^|\s)([A-Za-z][A-Za-z0-9_]*)=(.*?)(?=\s[A-Za-z][A-Za-z0-9_]*=|$)/g)].map((match) => [match[1], match[2]]));
    return { id, fields: redact(fields), raw: redact(cleanText(output, 65536)) };
  }
  async slurmLog(serverId, id) {
    const detail = await this.slurmDetail(serverId, id);
    const logfile = remotePath(detail.fields.StdOut || '');
    return { id: detail.id, path: logfile, text: await this.exec(serverId, 'tail -c 131072 -- ' + quote(logfile)) };
  }
  notificationGet() {
    const { url, enabled, types, cooldownMs, adapter } = this.data.notification;
    return { enabled: !!url && !!enabled, types, cooldownMs, adapter, configured: !!url,
      endpoint: url ? new URL(url).origin : '', sessionOnly: !credentials.encryptionAvailable(), locked: !!this.lockedEndpoint };
  }
  notificationSave(value) {
    const old = this.data.notification, url = value.clear === true ? '' : value.url === undefined || value.url === '' ? old.url : webhookUrl(value.url).toString();
    if (value.enabled && !url) throw new Error('A webhook URL is required');
    const types = Array.isArray(value.types) ? [...new Set(value.types.map((type) => cleanText(type, 80)))].slice(0, 20) : old.types;
    const adapter = value.adapter ?? old.adapter;
    if (!['auto', 'webhook', 'feishu'].includes(adapter)) throw new Error('Unknown webhook adapter');
    const notification = { enabled: value.enabled === true, url, adapter, types, cooldownMs: Math.min(3600000, Math.max(10000, Number(value.cooldownMs) || old.cooldownMs || 60000)) };
    const locked = this.lockedEndpoint;
    if (value.clear === true) this.lockedEndpoint = '';
    try { this.commit({ ...this.data, notification }); }
    catch (error) { this.lockedEndpoint = locked; throw error; }
    if (url !== old.url || adapter !== old.adapter) this.lastDelivered.clear();
    return this.notificationGet();
  }
  async dispatchEvent(event, test = false) {
    const settings = this.data.notification;
    if (this.closed || !settings.enabled || !settings.url) return { delivered: false, reason: 'disabled' };
    if (!test && !settings.types.includes(event.type)) return { delivered: false, reason: 'type' };
    const key = test ? 'test' : cleanText(event.serverId, 100) + ':' + cleanText(event.type, 80);
    if (this.dispatching.has(key) || this.lastDelivered.has(key) && this.now() - this.lastDelivered.get(key) < settings.cooldownMs) return { delivered: false, reason: 'cooldown' };
    if (this.dispatching.size >= 4) return { delivered: false, reason: 'busy' };
    this.dispatching.add(key);
    try {
      const result = await this.deliver(webhookUrl(settings.url), {
        application: 'ServerConsole',
        event: redact({ type: cleanText(event.type, 80), serverId: cleanText(event.serverId, 100), title: cleanText(event.title, 240), body: cleanText(event.body, 4000), at: Number(event.at) || this.now() }),
      }, settings.adapter);
      if (result?.delivered && this.data.notification === settings) {
        this.lastDelivered.set(key, this.now());
        if (this.lastDelivered.size > 2000) this.lastDelivered.delete(this.lastDelivered.keys().next().value);
      }
      return result;
    }
    finally { this.dispatching.delete(key); }
  }
  backupExport() {
    const supplied = this.exportState(), servers = this.getServers().map(publicServer);
    const ids = new Set(servers.map((s) => s.id));
    let omittedUnlinked = 0;
    // Removing a server keeps its local history. Don't export dangling references
    // that would prevent the rest of the backup from being restored.
    const linked = (items) => items.filter((item) => {
      if (!item.serverId || ids.has(item.serverId)) return true;
      omittedUnlinked++;
      return false;
    });
    const state = {};
    for (const key of ['rules', 'watches', 'templates', 'layouts', 'preferences']) {
      if (supplied[key] === undefined) continue;
      state[key] = redact(['rules', 'watches', 'templates'].includes(key) ? linked(supplied[key]) : supplied[key], key);
    }
    const workspaces = redact(linked(this.data.workspaces));
    return { format: 'serverconsole-config', version: 1, createdAt: this.now(), servers, workspaces, state, omittedUnlinked, credentialsIncluded: false, warning: 'Credentials are omitted. Review command templates and paths before sharing.' };
  }
  async backupImport(value, apply = false, operationId = String(crypto.randomUUID())) {
    if (apply) {
      validId(operationId);
      const committed = this.data.importResults.find((item) => item.operationId === operationId && item.status === 'committed');
      if (committed) return clone(committed);
    }
    if (!value || value.format !== 'serverconsole-config' || value.version !== 1 || Buffer.byteLength(JSON.stringify(value)) > 4 * 1024 * 1024) throw new Error('Invalid configuration backup');
    const servers = backupList(value.servers, 'servers').map((server) => {
      const clean = publicServer(server);
      if (!clean.host || typeof clean.host !== 'string' || /[\s\0]/.test(clean.host) || clean.host.length > 253) throw new Error('Invalid backup host');
      if (clean.port !== undefined && (!Number.isInteger(clean.port) || clean.port < 1 || clean.port > 65535)) throw new Error('Invalid backup port');
      if (['username', 'name', 'group', 'keyPath', 'sshAlias', 'color', 'proxyJump'].some((key) => clean[key] !== undefined &&
          (typeof clean[key] !== 'string' || /[\r\n\0]/.test(clean[key]))) ||
          clean.notes !== undefined && typeof clean.notes !== 'string' ||
          clean.compress !== undefined && typeof clean.compress !== 'boolean' ||
          clean.tags !== undefined && (!Array.isArray(clean.tags) || clean.tags.some((tag) => typeof tag !== 'string')) ||
          clean.authType !== undefined && !['password', 'agent', 'key'].includes(clean.authType)) throw new Error('Invalid server configuration');
      const existing = this.getServers().find((item) => item.id === clean.id);
      if (existing && (existing.host !== clean.host || (existing.port || 22) !== (clean.port || 22) || existing.username !== clean.username ||
          clean.proxyJump !== undefined && (existing.proxyJump || '') !== clean.proxyJump)) throw new Error('Backup endpoint differs from the existing server. Import into a separate configuration.');
      return clean;
    });
    const ids = new Set([...this.getServers().map((server) => server.id), ...servers.map((server) => server.id)]);
    const workspaces = backupList(value.workspaces, 'workspaces').map((workspace) => {
      const item = workspaceRecord(workspace, this.now(), true);
      if (!ids.has(item.serverId)) throw new Error('Invalid backup workspace server');
      return item;
    });
    if (value.state !== undefined && (!value.state || typeof value.state !== 'object' || Array.isArray(value.state))) throw new Error('Invalid backup state');
    const supplied = value.state || {};
    const current = this.exportState();
    const state = {};
    // Restoring settings never enables remote execution, schedules, or notifications.
    for (const key of ['rules', 'watches', 'templates']) {
      if (supplied[key] === undefined) continue;
      const items = backupList(supplied[key], key, 500).map((record) => {
        const sid = record.serverId ?? '';
        if (sid !== '' && !ids.has(sid)) throw new Error('Unknown server in backup');
        const item = workbenchItem(key, { ...record, enabled: false }, sid);
        return redact(item);
      });
      state[key] = mergeItems(current[key] || [], items);
    }
    const merged = new Map(this.data.workspaces.map((workspace) => [workspace.id, workspace]));
    for (const workspace of workspaces) {
      const existing = merged.get(workspace.id);
      if (existing && existing.serverId !== workspace.serverId) throw new Error('Workspace belongs to a different server');
      merged.set(workspace.id, workspace);
    }
    if (merged.size > 1000) throw new Error('Workspace limit reached');
    const preview = { servers: servers.length, workspaces: workspaces.length, sections: Object.keys(state), credentialsIncluded: false, applied: false };
    if (!apply) return preview;
    this.stateFile.assertWritable();
    if (this.importing) throw new Error('Configuration import is in progress');
    if (fs.existsSync(this.importTransaction.file)) throw new Error('An earlier configuration import requires recovery');
    if (this.stateFile.warning?.backup) this.persist();
    const previous = this.backupExport(), recoveryFile = path.join(path.dirname(this.file), 'configuration-before-import.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(recoveryFile, JSON.stringify(previous), { mode: 0o600 });
    this.importing = true;
    const result = { ...preview, operationId, status: 'committed', applied: true, recoveryAvailable: true, at: this.now() };
    let begun = false;
    try {
      this.importTransaction.begin(operationId);
      begun = true;
      const rollback = await this.importState({ ...state, servers });
      try {
        const draft = { ...this.data, workspaces: [...merged.values()], importResults: this.nextResults(result) };
        this.persist(draft); this.importTransaction.finish(); this.data = draft;
      } catch (error) {
        if (typeof rollback === 'function') {
          try { await rollback(); } catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Configuration import failed and rollback could not be completed'); }
        }
        throw error;
      }
    } catch (error) {
      if (begun) {
        try { this.importTransaction.recover(); } catch (recoveryError) { throw new AggregateError([error, recoveryError], 'Configuration import needs recovery before continuing'); }
      }
      throw error;
    } finally { this.importing = false; }
    try { this.onImport(clone(result)); } catch { /* A renderer notification cannot undo a committed import. */ }
    return result;
  }
  nextResults(receipt) {
    return [receipt, ...this.data.importResults.filter((record) => record.operationId !== receipt.operationId)].slice(0, 20);
  }
  supports(operation) { return ['workspaceList', 'workspaceSave', 'workspaceDelete', 'diagnostics', 'diagnosticsExport', 'slurmJobs', 'slurmDetail', 'slurmLog', 'notificationGet', 'notificationSave', 'notificationTest', 'backupExport', 'backupImport', 'backupResults'].includes(operation); }
  async request(request) {
    switch (request.operation) {
      case 'workspaceList': return clone(this.data.workspaces.filter((item) => !request.serverId || item.serverId === request.serverId));
      case 'workspaceSave': {
        const value = request.workspace || request.value || request;
        if (request.serverId && value.serverId !== request.serverId) throw new Error('Workspace belongs to a different server');
        return this.workspaceSave(value);
      }
      case 'workspaceDelete': {
        const id = validId(request.id);
        const existing = this.data.workspaces.find((item) => item.id === id);
        if (existing && request.serverId && request.serverId !== existing.serverId) throw new Error('Workspace belongs to a different server');
        this.commit({ ...this.data, workspaces: this.data.workspaces.filter((item) => item.id !== id) });
        return true;
      }
      case 'diagnostics': return this.diagnostics(request.serverId);
      case 'diagnosticsExport': return { version: 1, at: this.now(), report: redact(await this.diagnostics(request.serverId)), application: 'ServerConsole', credentialsIncluded: false };
      case 'slurmJobs': return this.slurmJobs(request.serverId);
      case 'slurmDetail': return this.slurmDetail(request.serverId, request.jobId || request.id);
      case 'slurmLog': return this.slurmLog(request.serverId, request.jobId || request.id);
      case 'notificationGet': return this.notificationGet();
      case 'notificationSave': return this.notificationSave(request.settings || request.value || request);
      case 'notificationTest': return this.dispatchEvent({ type: 'test', title: 'ServerConsole test notification', body: 'Explicit notification test', at: this.now() }, true);
      case 'backupExport': return this.backupExport();
      case 'backupResults': return clone(this.data.importResults);
      case 'backupImport': {
        const operationId = request.operationId ? validId(request.operationId) : crypto.randomUUID();
        try { return await this.backupImport(request.backup || request.value, request.apply === true, operationId); }
        catch (error) {
          if (request.apply === true && !this.importing && !fs.existsSync(this.importTransaction.file)) {
            const result = { operationId, status: 'failed', applied: false, error: redact(cleanText(error.message, 1000)), at: this.now() };
            try { this.commit({ ...this.data, importResults: this.nextResults(result) }); } catch { /* Disk failure remains an error; never change it into success. */ }
            try { this.onImport(result); } catch { /* Keep the original error. */ }
          }
          throw error;
        }
      }
      default: throw new Error('Unknown productivity operation');
    }
  }
}

module.exports = { ProductivityManager, redact, publicServer, sendWebhook };
