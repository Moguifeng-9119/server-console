const lang = require('./lang.cjs');

function sameEndpoint(a, b) {
  return Boolean(a && b && a.host === b.host && (a.port || 22) === (b.port || 22) && a.username === b.username &&
    (a.proxyJump || '') === (b.proxyJump || ''));
}
function sameConnection(a, b) {
  return sameEndpoint(a, b) && !!a.compress === !!b.compress &&
    ['authType', 'keyPath', 'agentPath', 'password', 'passphrase'].every((key) => (a[key] || '') === (b[key] || ''));
}

// A blank input reuses a saved credential only for the same SSH destination,
// authentication mode and, for passphrases, the same identity file.
function prepareServer(previous, input) {
  const cfg = { ...previous, ...input };
  const host = String(cfg.host || '').trim(), username = String(cfg.username || '').trim();
  const port = Number(cfg.port ?? 22), proxyJump = String(cfg.proxyJump || '').trim();
  const authType = ['agent', 'key'].includes(cfg.authType) ? cfg.authType : 'password';
  if (!host || /[\s\0]/.test(host)) throw new Error(lang.t('hostRequired'));
  if (!username || /[\r\n\0]/.test(username)) throw new Error(lang.t('userRequired'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(lang.t('portInvalid'));
  const keyPath = authType === 'key' ? String(cfg.keyPath || '').trim() : '';
  const agentPath = authType === 'agent' ? String(cfg.agentPath || '').trim() : '';
  if (authType === 'key' && !keyPath) throw new Error(lang.t('keyRequired'));
  const reuse = previous && sameEndpoint(previous, { host, port, username, proxyJump }) && (previous.authType || 'password') === authType;
  const value = { ...cfg, host, port, username, proxyJump, authType, keyPath, agentPath, compress: !!cfg.compress,
    name: String(cfg.name || '').trim() || host,
    password: authType === 'password' ? String(input.password || (reuse && previous.password) || '') : '',
    passphrase: authType === 'key' ? String(input.passphrase || (reuse && previous.keyPath === keyPath && previous.passphrase) || '') : '',
  };
  if (previous) value.id = previous.id;
  delete value.hasPassword; delete value.hasPassphrase;
  return value;
}

function inUse(id, { workbench, transfers, devsync, syncPlanner, forwardings, queue = null, sources = null }) {
  const data = workbench?.data;
  if (data?.tasks.some((task) => task.serverId === id && (task.pendingLaunch || task.schedule?.enabled || workbench.running.has(task.id) ||
    ['starting', 'running', 'unknown'].includes(task.status)))) return true;
  if (data?.logs.some((log) => log.serverId === id && log.enabled !== false)) return true;
  if (devsync?.pairs.some((p) => p.serverId === id && p.enabled)) return true;
  if (syncPlanner?.runs.some((r) => r.serverId === id && ['copying', 'deleting'].includes(r.status))) return true;
  if (forwardings?.list().some((f) => f.serverId === id && (f.enabled || f.status === 'starting' || f.status === 'listening'))) return true;
  if (workbench?.queue?.hasLive(id) || workbench?.slurm?.hasLive(id) || queue?.hasLive(id) || sources?.has(id)) return true;
  for (const task of transfers?.tasks.values() || []) {
    if ((task.serverId === id || task.peerId === id) && (task._cleaning || ['running', 'queued', 'paused'].includes(task.status))) return true;
  }
  return false;
}
module.exports = { sameConnection, sameEndpoint, prepareServer, inUse };
