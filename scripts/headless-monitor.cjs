const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { HistoryStore } = require('../electron/history-store.cjs');
const { headlessAlerts } = require('../electron/monitoring/headless-alerts.cjs');
const { collectViaSSH, buildSample } = require('../electron/monitoring/headless-sample.cjs');

function normalizeConfig(value) {
  if (!value || !Array.isArray(value.servers) || !value.servers.length || value.servers.length > 100) throw new Error('Configure between 1 and 100 trusted SSH aliases');
  const ids = new Set();
  const servers = value.servers.map((server) => {
    const alias = String(server.alias || ''), id = String(server.id || alias);
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(alias) || !/^[A-Za-z0-9_-]{1,100}$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate SSH alias/server ID');
    ids.add(id); return { id, alias, name: String(server.name || alias).slice(0, 120) };
  });
  const port = Number(value.port ?? 9187); if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid listening port');
  const host = String(value.host || '127.0.0.1'); if (!/^[A-Za-z0-9.:[\]-]+$/.test(host)) throw new Error('Invalid listening host');
  return { servers, port, host, intervalMs: Math.max(5000, Math.min(60000, Math.round(Number(value.intervalMs)) || 10000)) };
}

function tokenMatches(header, token) {
  const supplied = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(supplied).digest(), crypto.createHash('sha256').update(token).digest());
}

async function createHeadlessMonitor({ config, token, directory, collect = collectViaSSH, history = null, endpoint = null, deliver, onError = (error) => process.stderr.write('Collector: ' + String(error.message || error) + '\n') }) {
  const settings = normalizeConfig(config);
  if (typeof token !== 'string' || !/^[!-~]{32,512}$/.test(token)) throw new Error('SC_MONITOR_TOKEN must contain at least 32 bytes, using visible ASCII without spaces');
  const store = history || new HistoryStore(directory, onError), snapshots = new Map(), previous = new Map(), busy = new Set();
  const nextAt = new Map(), active = new Set(), rounds = new Set();
  let alerts = null;
  try {
    if (config.rules?.length || config.watches?.length || fs.existsSync(path.join(directory, 'collector-alerts.json'))) {
      alerts = await headlessAlerts({ directory, servers: settings.servers, rules: config.rules, watches: config.watches, endpoint, store, deliver, onError });
    }
  } catch (error) { await store.close(); throw error; }
  let closing = false, activeQueries = 0, nextServer = 0;
  const sample = async (server) => {
    let current;
    try {
      const response = await collect(server);
      if (closing) return;
      current = buildSample(server, response, previous.get(server.id), settings.intervalMs);
      previous.set(server.id, current);
    } catch {
      if (closing) return;
      previous.delete(server.id);
      current = { snapshot: { id: server.id, name: server.name, status: 'offline', gpus: [], processes: [], gpuProcessesAvailable: false, collectedAt: Date.now() } };
    }
    const snapshot = current.snapshot;
    snapshots.set(server.id, snapshot);
    try { alerts?.observe(snapshot); } catch (error) { snapshot.alertStatus = 'error'; onError(error); }
    try {
      if (snapshot.status === 'offline') await store.request('gap', { server: server.id, at: snapshot.collectedAt });
      else await store.request('snapshot', { ...snapshot, resources: current.resources });
    } catch (error) { snapshot.historyStatus = 'error'; onError(error); }
  };
  // Fill freed slots immediately. Large host lists must not wait one entire
  // collection interval for every group of four.
  const pump = () => {
    if (closing) return;
    for (let i = 0; i < settings.servers.length && busy.size < 4; i++) {
      const server = settings.servers[nextServer];
      nextServer = (nextServer + 1) % settings.servers.length;
      if (busy.has(server.id) || (nextAt.get(server.id) || 0) > Date.now()) continue;
      busy.add(server.id); nextAt.set(server.id, Date.now() + settings.intervalMs);
      const work = sample(server).catch(onError).finally(() => {
        busy.delete(server.id); active.delete(work);
        for (const round of rounds) {
          round.pending.delete(server.id);
          if (!round.pending.size) { rounds.delete(round); round.resolve(); }
        }
        if (!closing) queueMicrotask(pump);
      });
      active.add(work);
    }
  };
  const poll = async () => {
    if (closing) return;
    // A round includes samples already in flight and hosts waiting for a slot.
    const done = new Promise((resolve) => rounds.add({ pending: new Set(settings.servers.map((s) => s.id)), resolve }));
    for (const s of settings.servers) if (!busy.has(s.id)) nextAt.delete(s.id);
    pump();
    await done;
  };
  const server = http.createServer(async (request, response) => {
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); response.end(JSON.stringify(value)); };
    if (!tokenMatches(request.headers.authorization, token)) { send(401, { error: 'Authentication required' }); return; }
    if (request.method !== 'GET') { send(405, { error: 'Read-only API' }); return; }
    if (!request.url || request.url.length > 4096) { send(400, { error: 'Invalid request' }); return; }
    if (activeQueries >= 16) { send(429, { error: 'Query limit reached' }); return; }
    activeQueries++;
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/api/servers') { send(200, settings.servers.map((host) => snapshots.get(host.id) || { id: host.id, name: host.name, status: 'connecting', gpus: [] })); return; }
      if (url.pathname === '/api/v1/observation' || url.pathname === '/api/events' || url.pathname === '/api/usage') {
        const id = url.searchParams.get('serverId');
        const target = settings.servers.find((s) => s.id === id);
        if (!target) { send(404, { error: 'Unknown monitored server' }); return; }
        if (url.pathname === '/api/usage') {
          const rangeDays = Number(url.searchParams.get('rangeDays') || '30');
          if (!Number.isInteger(rangeDays) || rangeDays < 1 || rangeDays > 365) { send(400, { error: 'Invalid range' }); return; }
          send(200, await store.request('usageReport', { servers: [target], rangeDays })); return;
        }
        const events = await store.request('notificationList', { serverId: id, limit: url.pathname === '/api/events' ? 200 : 20 });
        if (url.pathname === '/api/events') { send(200, events); return; }
        const snapshot = snapshots.get(id) || { id, name: target.name, status: 'connecting', gpus: [] };
        send(200, { version: 1, serverId: id, generatedAt: Date.now(), intervalMs: settings.intervalMs, snapshot,
          resources: previous.get(id)?.resources || null, alertsManaged: !!alerts?.owns(id), events });
        return;
      }
      if (url.pathname === '/api/history') {
        const id = url.searchParams.get('serverId'), range = Number(url.searchParams.get('rangeMs') || 3600000);
        if (!settings.servers.some((host) => host.id === id) || ![1800000, 3600000, 43200000, 86400000, 7 * 86400000].includes(range)) { send(400, { error: 'Invalid history range/server' }); return; }
        const at = Number(url.searchParams.get('end') || Date.now());
        if (!Number.isSafeInteger(at) || at < 1 || at > Date.now() + 60000) { send(400, { error: 'Invalid history end time' }); return; }
        const device = String(url.searchParams.get('device') || 'all').slice(0, 200), metric = String(url.searchParams.get('metric') || 'util').slice(0, 100);
        send(200, await store.request('query', { serverId: id, device, metric, rangeMs: range, end: at })); return;
      }
      send(404, { error: 'Unknown endpoint' });
    } catch { send(500, { error: 'Monitoring query failed' }); }
    finally { activeQueries--; }
  });
  server.requestTimeout = 10000; server.headersTimeout = 10000; server.maxConnections = 32;
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(settings.port, settings.host, () => { server.removeListener('error', reject); resolve(true); }); }); }
  catch (error) { await alerts?.close(); await store.close(); throw error; }
  const timer = setInterval(pump, 250); timer.unref(); pump();
  return { server, poll, snapshots, async close() {
    if (closing) return;
    closing = true; clearInterval(timer);
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await Promise.allSettled([...active]);
    for (const round of rounds) round.resolve();
    rounds.clear();
    try { await alerts?.close(); } finally { await store.close(); }
  } };
}

if (require.main === module) {
  const configPath = process.argv[2], directory = process.argv[3];
  if (!configPath || !directory) { process.stderr.write('Usage: node scripts/headless-monitor.cjs config.json /absolute/data-directory\n'); process.exitCode = 1; }
  else if (!path.isAbsolute(directory)) { process.stderr.write('Data directory must be absolute\n'); process.exitCode = 1; }
  else {
    Promise.resolve().then(async () => {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const monitor = await createHeadlessMonitor({ config, directory, token: process.env.SC_MONITOR_TOKEN,
        endpoint: { url: process.env.SC_MONITOR_WEBHOOK, adapter: process.env.SC_MONITOR_ADAPTER } });
      process.stdout.write('Headless monitoring listening at ' + (config.host || '127.0.0.1') + ':' + monitor.server.address().port + '\n');
      let stopping = false; const stop = () => { if (stopping) return; stopping = true; void monitor.close().then(() => { process.exitCode = 0; }, () => { process.exitCode = 1; }); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
    }).catch((error) => { process.stderr.write(String(error.message || error) + '\n'); process.exitCode = 1; });
  }
}
module.exports = { createHeadlessMonitor, normalizeConfig, tokenMatches };
