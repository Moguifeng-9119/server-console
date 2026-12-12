const { ipcMain, BrowserWindow, Notification, dialog, app, safeStorage } = require('electron');
const nodeCrypto = require('node:crypto');
const lang = require('./lang.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { prepareServer, sameEndpoint, sameConnection, inUse } = require('./server-lifecycle.cjs');
const { serverSummary, publicEvent } = require('./status-summary.cjs');
const { redact } = require('./redaction.cjs');
const { Pool, Connection, setHostKeyChecker, setInteractiveHandler, setJumpResolver } = require('./ssh.cjs');
const store = require('./store.cjs');
const localfs = require('./localfs.cjs');
const sshconfig = require('./sshconfig.cjs');
const audit = require('./audit.cjs');
const hostkeys = require('./hostkeys.cjs');
const { ForwardingManager } = require('./forwardings.cjs');
const { TransferManager } = require('./transfer.cjs');
const { HistoryStore } = require('./history-store.cjs');
const { TieredScheduler } = require('./monitoring/scheduler.cjs');
const { HistoryAggregator } = require('./monitoring/history-aggregator.cjs');
const { HistoryWriter } = require('./history-writer.cjs');
const { TextEditor } = require('./text-editor.cjs');
const { TextReader } = require('./text-reader.cjs');
const { createFrame, computeDelta } = require('./monitoring/protocol.cjs');

const pool = new Pool();
let servers = [];
let intervalMs = 2000;
let historyStore = null;
let transfers = null;
let forwardings = null;
let workbench = null;
let productivity = null, sources = null;
let notifications = null, thresholdNotifications = null;
let devsync = null;
let syncPlanner = null;
let historyWriter = null;
const aggregator = new HistoryAggregator();
const published = new Map(), sequences = new Map(), resources = new Map(), stagingAt = new Map();
const epoch = nodeCrypto.randomUUID();
let historyTimer = null;
const backgroundTimers = [];
let configWatchPath = '';
let knownAliases = null; // 上次 config 的别名集合（null=尚未建立基线，首次不报删除）

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed?.() || w.webContents.isDestroyed?.()) continue;
    try { w.webContents.send(channel, payload); } catch (error) { logError('broadcast ' + channel, error); }
  }
}

function logError(tag, e) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `[${new Date().toISOString()}] ${tag}: ${redact(String(e && e.stack ? e.stack : e))}\n`);
  } catch {
    /* noop */
  }
}

function enqueueHistory(buckets) { if (historyWriter) void historyWriter.enqueue(buckets).catch(historyError); }
function observe(snapshot) {
  try { aggregator.ingestSnapshot(snapshot); } catch (error) { historyError(error); }
  try { workbench?.consumeSnapshot(snapshot); } catch (error) { logError('workbench-observation', error); }
  if (!snapshot.lastLane || snapshot.lastLane === 'processes' || snapshot.lastLane === 'legacy') {
    void historyStore?.request('usageSnapshot', snapshot).catch(historyError);
  }
  if (!snapshot.lastLane || snapshot.lastLane === 'system') {
    void workbench?.observeResources(snapshot.id, { maxAgeMs: 5000 }).catch((error) => {
      logError('resources', error);
      const previous = resources.get(snapshot.id);
      if (previous && Date.now() - previous.gapAt > 5000) {
        previous.gapAt = Date.now();
        for (const channel of previous.channels) aggregator.ingest({ ...channel, at: Date.now(), value: null });
      }
    });
  }
  if (Date.now() - (stagingAt.get(snapshot.id) || 0) > 30000) {
    stagingAt.set(snapshot.id, Date.now()); void transfers?.collectStaging({ serverId: snapshot.id });
  }
}
function publish(snapshot) {
  const before = published.get(snapshot.id), seq = (sequences.get(snapshot.id) || 0) + 1;
  const keyframe = !before || seq % 100 === 0;
  const frame = createFrame({ serverId: snapshot.id, epoch, lane: snapshot.lastLane || 'gpu', seq,
    kind: keyframe ? 'keyframe' : 'delta', payload: keyframe ? snapshot : computeDelta(before, snapshot) || {} });
  frame.baseSeq = seq - 1; published.set(snapshot.id, snapshot); sequences.set(snapshot.id, seq);
  broadcast('ssh:frame', frame);
}
function collectionStatus(status) {
  const at = Date.now(), previous = workbench?.snapshots.get(status.id) || published.get(status.id);
  enqueueHistory(aggregator.gap(status.id, at, status.status === 'online' ? status.lane : null));
  if (status.status !== 'online') void historyStore?.request('gap', { server: status.id, at }).catch(historyError);
  else if (status.lane === 'processes') void historyStore?.request('usageGap', { server: status.id }).catch(historyError);
  const gpus = status.gpuProcessesAvailable === false ? (previous?.gpus || []).map((gpu) => ({ ...gpu, procs: [] })) : previous?.gpus || [];
  workbench?.consumeSnapshot({ id: status.id, processes: [], cpuUsage: null, memUsed: 0, memTotal: 0, ...previous, ...status, gpus, monitoring: { ...previous?.monitoring, laneHealth: status.laneHealth }, collectedAt: at, lastLane: status.lane });
  broadcast('ssh:status', status);
}
function recordResources(serverId, sample) {
  const channels = [];
  for (const { value, ...record } of require('./monitoring/resource-channels.cjs').resourceChannels(sample)) {
    const channel = { ...record, server: serverId };
    channels.push(channel); aggregator.ingest({ ...channel, at: sample.at, value });
  }
  resources.set(serverId, { channels, gapAt: 0 });
  void workbench?.diagnoseRuns(serverId, sample).catch(historyError);
}
let lastHistoryError = 0;
function historyError(error) {
  logError('history', error);
  if (Date.now() - lastHistoryError > 60000) {
    lastHistoryError = Date.now(); broadcast('history:error', { error: String(error) });
  }
}
const scheduler = new TieredScheduler({ configs: () => sources?.sources.size ? servers.filter((server) => !sources.uses(server.id)) : servers, getConnection: (cfg) => pool.get(cfg), interval: () => intervalMs,
  onObservation: observe, onSnapshot: publish, onStatus: collectionStatus, onError: (error, _cfg, lane) => logError('monitor-' + lane, error) });
function tick() { scheduler.tick(); }
function queryHistory(query) {
  return sources.history(query, (local) => historyStore.request('query', local));
}
function clearTelemetry(id) {
  scheduler.remove(id);
  published.delete(id); resources.delete(id); stagingAt.delete(id);
  enqueueHistory(aggregator.removeServer(id));
  workbench?.forgetServer(id);
  broadcast('ssh:reset', id);
  void historyStore?.request('gap', { server: id, at: Date.now() }).catch(historyError);
}
function receiveCollector(snapshot, sample) {
  publish(snapshot);
  try { workbench?.consumeSnapshot(snapshot); } catch (error) { logError('collector-observation', error); }
  if (sample) void workbench?.diagnoseRuns(snapshot.id, sample).catch(historyError);
}
function start() { scheduler.start(); }

function persist(next = servers) {
  store.save(next);
  servers = next;
  start();
}

// 统一包装：成功 {ok:true,data}，失败 {ok:false,error}
function wrap(fn) {
  return async (_e, arg) => {
    try {
      return { ok: true, data: await fn(arg) };
    } catch (e) {
      const code = e?.code;
      return { ok: false, error: (e && e.message) || String(e), ...(['TEXT_CHANGED', 'TEXT_ENCODING'].includes(code) ? { code } : {}) };
    }
  };
}

function getCfg(id) {
  const cfg = servers.find((s) => s.id === id);
  if (!cfg) throw new Error(lang.t('serverMissing'));
  return cfg;
}
async function getConn(id) {
  return pool.get(getCfg(id));
}

function validateServerCfg(cfg) { return prepareServer(null, cfg); }

const posixJoin = (dir, name) => (!dir || dir === '.' ? name : dir.replace(/\/$/, '') + '/' + name);
const { transferEntries } = require('./transfer-paths.cjs');
const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
function formatBytesHuman(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`;
}

// ===== ~/.ssh/config 变化检测 =====
function inspectConfig(filePath) {
  try {
    const parsed = sshconfig.readConfig(filePath);
    const { added, changed } = sshconfig.diffConfig(parsed.entries, servers);
    const removed = [];
    const curAliases = new Set(parsed.entries.map((e) => e.alias));
    if (knownAliases) {
      // 上次有、这次没有的别名，且程序里存在同名服务器 → 提醒，绝不自动删除
      for (const alias of knownAliases) {
        if (curAliases.has(alias)) continue;
        const srv = servers.find((s) => s.name === alias);
        if (srv) removed.push({ targetId: srv.id, alias, name: srv.name, host: srv.host });
      }
    }
    knownAliases = curAliases; // 首次调用建立基线（不把缺失当删除）
    if (added.length || changed.length || removed.length) {
      broadcast('sshconfig:changed', { path: parsed.path, added, changed, removed });
    }
    return { entries: parsed.entries, added, changed, removed };
  } catch (e) {
    return { entries: [], added: [], changed: [], removed: [], error: e.message };
  }
}

function watchDefaultConfig() {
  const info = sshconfig.defaultInfo();
  if (!info.configExists) return;
  configWatchPath = info.configPath;
  fs.watchFile(configWatchPath, { interval: 1000 }, () => inspectConfig(configWatchPath));
}

function registerIpc() {
  ipcMain.handle('app:notify', (_e, { title, body }) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  });

  ipcMain.handle('store:info', () => store.info());

  ipcMain.handle('audit:list', () => audit.loadRecent());
  ipcMain.handle('audit:append', (_e, entry) => {
    audit.append(entry);
    return true;
  });

  // 主机指纹信任库（TOFU）
  ipcMain.handle('hostkeys:list', () => hostkeys.list());
  ipcMain.handle('hostkeys:remove', (_e, keyId) => hostkeys.remove(String(keyId)));
  ipcMain.handle('security:get', () => hostkeys.getOpts());
  ipcMain.handle('security:set', (_e, o) => hostkeys.setOpts(o || {}));

  // 交互式认证作答回传
  ipcMain.handle('ssh:interactive-reply', (_e, { reqId, answers }) => {
    const p = pendingInteractive.get(String(reqId));
    if (p) {
      pendingInteractive.delete(String(reqId));
      p.resolve(Array.isArray(answers) ? answers.map(String) : []);
    }
    return true;
  });

  ipcMain.handle('servers:list', () => servers.map(store.publicView));

  ipcMain.handle('servers:add', async (_e, cfg) => {
    try {
      const v = validateServerCfg(cfg);
      if (v.password || v.passphrase) await store.beforeEncrypt();
      const full = { ...cfg, ...v, id: `srv_${nodeCrypto.randomUUID()}` };
      persist([...servers, full]);
      return { ok: true, server: store.publicView(full) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  const textEditor = new TextEditor({ getConnection: getConn, getStaging: () => transfers.staging });
  const assertUnused = (id) => {
    if (textEditor.hasLive(id) || inUse(id, { workbench, transfers, devsync, syncPlanner, forwardings, sources })) throw new Error(lang.t('serverInUse'));
  };
  const resetConnection = (id) => {
    closeServerTerminals(id); clearTelemetry(id); pool.remove(id);
  };
  ipcMain.handle('servers:update', async (_e, cfg) => {
    try {
      if (cfg.password || cfg.passphrase) await store.beforeEncrypt();
      const previous = getCfg(cfg.id);
      const updated = prepareServer(previous, cfg);
      const changed = !sameConnection(previous, updated);
      if (!sameEndpoint(previous, updated)) assertUnused(previous.id);
      const next = servers.map((server) => server === previous ? updated : server);
      store.save(next);
      if (changed) {
        servers = next; resetConnection(previous.id); start();
      } else {
        // Preserve object identity for the live stream, shell and pending open calls.
        Object.assign(previous, updated);
      }
      return { ok: true, server: store.publicView(updated) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('servers:remove', (_e, id) => {
    getCfg(id); assertUnused(id);
    const next = servers.filter((s) => s.id !== id);
    store.save(next); servers = next;
    resetConnection(id); sequences.delete(id); start();
    return true;
  });

  ipcMain.handle('servers:test', async (_e, cfg) => {
    let conn;
    try {
      const value = prepareServer(cfg.id ? getCfg(cfg.id) : null, cfg);
      conn = new Connection({ ...value, id: '__test__' });
      const snap = await conn.collect();
      return { ok: true, gpus: snap.gpus.length, processes: snap.processes.length };
    } catch (e) { return { ok: false, error: e.message }; }
    finally { conn?.close(); }
  });

  ipcMain.handle('ssh:setInterval', (_e, ms) => {
    intervalMs = Math.max(200, Math.min(60000, Number(ms) || 2000));
    start();
    return intervalMs;
  });

  ipcMain.handle('ssh:set-focused', (_e, id) => {
    scheduler.focus(typeof id === 'string' && servers.some((s) => s.id === id) ? id : null);
    return true;
  });

  // Slow collectors can publish before the renderer subscribes. A reload
  // must not have to wait up to a minute for the next observation.
  ipcMain.handle('ssh:collector-frames', () => [...published.values()]
    .filter((sample) => sample.monitoring?.mode === 'headless')
    .map((payload) => createFrame({ serverId: payload.id, epoch, lane: 'health', seq: sequences.get(payload.id), kind: 'keyframe', payload })));
  ipcMain.handle('ssh:snapshot-current', (_e, id) => ({ snapshot: published.get(id) || null, seq: sequences.get(id) || 0, epoch }));
  ipcMain.handle('ssh:visibility', (_e, hidden) => { scheduler.setHidden(!!hidden); return true; });
  ipcMain.handle('ssh:kill', async (_e, { id, pid, signal, expectedStartTicks }) => {
    try {
      if (sources?.uses(id)) throw new Error('Switch to direct SSH before controlling a monitored process');
      const res = await pool.get(getCfg(id)).kill(pid, signal, expectedStartTicks);
      if (res.ok) setTimeout(tick, 300);
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ssh:restartService', async (_e, { id, service }) => {
    try {
      return await pool.get(getCfg(id)).restartService(service);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // 通用命令执行（快速命令片段等）：30s 超时，返回 stdout/stderr
  ipcMain.handle('ssh:exec', wrap(async ({ id, cmd }) => {
    const conn = await getConn(id);
    const { stdout, stderr } = await conn.exec(String(cmd), 30000);
    return { stdout, stderr };
  }));

  // ============ 本机文件对话框 ============
  ipcMain.handle('dialog:openFiles', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dialog:openDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return r.canceled ? '' : r.filePaths[0];
  });
  ipcMain.handle('dialog:pickKey', async () => {
    const r = await dialog.showOpenDialog({
      title: lang.t('chooseKey'),
      properties: ['openFile'],
      filters: [{ name: lang.t('allFiles'), extensions: ['*'] }],
    });
    return r.canceled ? '' : r.filePaths[0];
  });
  ipcMain.handle('dialog:save', async (_e, arg) => {
    const r = await dialog.showSaveDialog({ defaultPath: arg?.defaultPath, title: arg?.title || lang.t('download') });
    return r.canceled ? '' : r.filePath;
  });

  // ============ SSH config 解析 / 监听 ============
  ipcMain.handle('sshconfig:default', () => sshconfig.defaultInfo());
  ipcMain.handle('sshconfig:read', wrap((p) => sshconfig.readConfig(p)));
  ipcMain.handle(
    'sshconfig:statKey',
    wrap((p) => ({ path: p, exists: !!p && fs.existsSync(p) })),
  );
  ipcMain.handle('sshconfig:refresh', (_e, p) => inspectConfig(p || configWatchPath));

  // ============ 本地文件系统 ============
  ipcMain.handle('local:list', wrap((p) => localfs.list(p)));
  ipcMain.handle('local:home', () => localfs.homeDir());
  ipcMain.handle('local:roots', () => localfs.roots());
  ipcMain.handle('local:mkdir', wrap((p) => localfs.mkdirp(p)));
  ipcMain.handle('local:rename', wrap(({ from, to }) => localfs.rename(from, to)));
  ipcMain.handle('local:delete', wrap((p) => localfs.rmrf(p)));

  // ============ 远程 SFTP ============
  ipcMain.handle(
    'sftp:list',
    wrap(async ({ id, path: p }) => (await getConn(id)).listDir(p)),
  );
  ipcMain.handle('sftp:home', wrap(async ({ id }) => (await getConn(id)).homePath()));
  ipcMain.handle('sftp:mkdir', wrap(async ({ id, path: p }) => (await getConn(id)).mkdirpRemote(p)));
  ipcMain.handle('sftp:rename', wrap(async ({ id, from, to }) => (await getConn(id)).renameRemote(from, to)));
  ipcMain.handle('sftp:delete', wrap(async ({ id, path: p }) => (await getConn(id)).removeRemote(p)));
  ipcMain.handle('sftp:stat', wrap(async ({ id, path: p }) => (await getConn(id)).statRemote(p)));

  const textReader = new TextReader({ getConnection: getConn });
  ipcMain.handle('sftp:readText', wrap((request) => textReader.read(request)));
  ipcMain.handle('sftp:readChunk', wrap((request) => textReader.chunk(request)));

  ipcMain.handle('sftp:readBinary', wrap((request) => textReader.binary(request)));

  ipcMain.handle('sftp:writeText', wrap((request) => textEditor.write(request)));

  // 文件搜索：远程 find（限制深度与条数）
  ipcMain.handle(
    'sftp:search',
    wrap(async ({ id, base, keyword }) => {
      const conn = await getConn(id);
      const kw = String(keyword).replace(/['"]/g, '').slice(0, 120);
      const cmd = `find ${shq(base)} -maxdepth 4 -iname ${shq('*' + kw + '*')} 2>/dev/null | head -200`;
      const { stdout } = await conn.exec(cmd, 20000);
      return {
        base,
        paths: stdout
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean),
      };
    }),
  );

  // 压缩：tar czf
  ipcMain.handle(
    'sftp:archive',
    wrap(async ({ id, cwd, names, archiveName }) => {
      const conn = await getConn(id);
      const target = archiveName.endsWith('.tar.gz') || archiveName.endsWith('.tgz') ? archiveName : archiveName + '.tar.gz';
      const cmd = `cd ${shq(cwd)} && tar -czf ${shq(target)} -- ${names.map(shq).join(' ')}`;
      const { stdout, stderr } = await conn.exec(cmd, 120000);
      if (stderr && /permission denied/i.test(stderr)) throw new Error(stderr);
      return { name: target, stdout };
    }),
  );

  // 解压：tar / unzip
  ipcMain.handle(
    'sftp:extract',
    wrap(async ({ id, cwd, path: p }) => {
      const conn = await getConn(id);
      let cmd;
      if (/\.tar\.(gz|tgz|bz2|xz)$/i.test(p) || /\.tgz$/i.test(p)) cmd = `cd ${shq(cwd)} && tar -xf ${shq(p)}`;
      else if (/\.zip$/i.test(p)) cmd = `cd ${shq(cwd)} && (unzip -o -- ${shq(p)} || (echo 'NO_UNZIP' && exit 1))`;
      else cmd = `cd ${shq(cwd)} && tar -xf ${shq(p)}`;
      const { stderr, stdout } = await conn.exec(cmd, 120000);
      if (/NO_UNZIP/i.test(stderr + stdout)) throw new Error(lang.t('noUnzip'));
      if (stderr && /permission denied/i.test(stderr)) throw new Error(stderr);
      return { ok: true };
    }),
  );

  // 修改远程文件权限：chmod
  ipcMain.handle(
    'sftp:chmod',
    wrap(async ({ id, path: p, mode }) => {
      const conn = await getConn(id);
      const sftp = await conn.sftp();
      const numMode = typeof mode === 'number' ? mode : parseInt(String(mode), 8);
      if (Number.isNaN(numMode)) throw new Error(lang.t('invalidConfig', { detail: 'Unix mode (755 / 644)' }));
      return new Promise((resolve, reject) => {
        sftp.chmod(p, numMode, (err) => {
          if (err) reject(err);
          else resolve(true);
        });
      });
    }),
  );

  // ============ 并行命令：多服务器同时执行，输出按行缓冲节流广播 ============
  const { CommandHistory } = require('./cmdhistory.cjs');
  const cmdHistory = new CommandHistory({ file: path.join(app.getPath('userData'), 'command-history.json') }).init();
  ipcMain.handle('cmdhistory:list', wrap((req) => cmdHistory.list(req && typeof req === 'object' ? req.query : '')));
  ipcMain.handle('cmdhistory:delete', wrap(({ id }) => cmdHistory.remove(String(id || ''))));
  ipcMain.handle('cmdhistory:clear', wrap(() => cmdHistory.clear()));
  const parallelRuns = new Map(); // runId -> { stop, remaining }
  ipcMain.handle(
    'parallel:run',
    wrap(async ({ ids, cmd }) => {
      const runId = `pc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const command = String(cmd || '').trim();
      if (!command) throw new Error(lang.t('commandEmpty'));
      if (!ids.length) throw new Error(lang.t('serverSelect'));
      const histState = { failures: 0, results: 0 };
      const buf = new Map(); // serverId -> 待发送文本
      let remaining = ids.length;
      const flush = setInterval(() => {
        for (const [serverId, text] of buf) {
          if (text) {
            buf.set(serverId, '');
            broadcast('parallel:data', { runId, serverId, text });
          }
        }
      }, 250);
      const finishOne = (serverId, failed = false) => {
        broadcast('parallel:data', { runId, serverId, done: true });
        histState.results += 1;
        if (failed) histState.failures += 1;
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(flush);
          parallelRuns.delete(runId);
          broadcast('parallel:done', { runId });
          try {
            cmdHistory.record({ command, servers: ids.map((sid) => servers.find((s) => s.id === sid)?.name || sid), source: 'parallel', ok: histState.failures === 0 && histState.results === ids.length });
          } catch { /* 历史写入失败不影响执行结果 */ }
        }
      };
      const run = { stop: () => clearInterval(flush), remaining: ids.length, streams: new Set() };
      parallelRuns.set(runId, run);
      for (const id of ids) {
        (async () => {
          try {
            const conn = await getConn(id);
            const res = await conn.execStream(command, {
              timeout: 0,
              onStream: (stream) => run.streams.add(stream),
              onLine: (line) => {
                const cur = buf.get(id) || '';
                buf.set(id, cur + line + '\n');
              },
            });
            if (res.stderr) buf.set(id, (buf.get(id) || '') + res.stderr);
            finishOne(id);
          } catch (e) {
            buf.set(id, (buf.get(id) || '') + `[${lang.t('error')}] ${e.message}\n`);
            finishOne(id, true);
          }
        })();
      }
      return runId;
    }),
  );
  ipcMain.handle('parallel:stop', (_e, runId) => {
    const run = parallelRuns.get(String(runId));
    if (run) {
      for (const s of run.streams) {
        try {
          s.close();
        } catch {
          /* noop */
        }
      }
      run.stop();
      parallelRuns.delete(String(runId));
      broadcast('parallel:done', { runId: String(runId) });
    }
    return true;
  });

  // ============ 快速命令片段 ============
  const { StateFile, records } = require('./state-file.cjs');
  const snippetsFile = new StateFile(path.join(app.getPath('userData'), 'snippets.json'));
  const validSnippets = (list) => records(list) && list.every((sn) =>
    typeof sn.id === 'string' && typeof sn.name === 'string' && typeof sn.cmd === 'string');
  let snippets = snippetsFile.load(validSnippets) || [];
  ipcMain.handle('snippets:list', () => snippets);
  ipcMain.handle('snippets:set', (_e, list) => {
    if (!validSnippets(list)) throw new Error('Invalid command snippets');
    if (list.some((sn) => !sn.name.trim() || !sn.cmd.trim())) throw new Error(lang.t('settings.incompleteSnippet'));
    snippetsFile.write(list);
    snippets = list;
    broadcast('snippets:changed', list);
    return true;
  });

  // ============ 告警 Webhook（钉钉/飞书/企微自定义机器人，按 URL 自动识别格式） ============
  const { NotificationService, AlertEndpoint } = require('./notification-service.cjs');
  const { webhookUrl, sendWebhook } = require('./webhook.cjs');
  const alertEndpoint = new AlertEndpoint(app.getPath('userData'), store);
  thresholdNotifications = new NotificationService({ store: historyStore, settings: () => alertEndpoint.settings(), channel: 'alerts', onError: historyError });
  thresholdNotifications.start();
  ipcMain.handle('webhook:get', () => alertEndpoint.info());
  ipcMain.handle('webhook:set', async (_e, o) => {
    if (o?.url) await store.beforeEncrypt();
    alertEndpoint.save(String(o?.url || '')); thresholdNotifications.wake(); return true;
  });
  ipcMain.handle('webhook:send', wrap(async (payload) => {
    const settings = alertEndpoint.settings();
    if (!settings.enabled) return false;
    const title = String(payload?.title || lang.t('alarm')).slice(0, 240);
    const body = String(payload?.body || '').slice(0, 2000);
    const result = await sendWebhook(webhookUrl(settings.url), { text: redact('【' + title + '】' + body) });
    return !!result?.delivered;
  }));
  ipcMain.handle('webhook:queue', wrap(async (payload) => {
    if (!alertEndpoint.url) return false;
    const serverId = String(payload?.serverId || '');
    if (!servers.some((s) => s.id === serverId)) throw new Error('Invalid alert server');
    const event = { id: payload.id, type: 'desktop-alert', serverId, title: String(payload.title || lang.t('alarm')),
      body: String(payload.body || ''), at: Date.now() };
    return (await thresholdNotifications.offer(event)).inserted;
  }));

  // ============ 内嵌 SSH 终端 ============
  // ============ 内嵌 SSH 终端（多会话：主进程持有，切 tab/重开不丢，缓冲有界） ============
  const TERMINAL_BUF_CAP = 256 * 1024; // 每会话回放缓冲上限（环形裁剪）
  const terminals = new Map(); // termId -> { stream, serverId, buf, sequence, attached, createdAt }
  const termData = (termId, s) => {
    const t = terminals.get(termId);
    if (!t) return;
    t.buf = (t.buf + s).slice(-TERMINAL_BUF_CAP);
    t.sequence += 1;
    if (t.attached) broadcast('terminal:data', { termId, data: s, sequence: t.sequence });
  };
  const broadcastSessions = () => broadcast('terminal:sessions', [...terminals.entries()].map(([termId, t]) => ({ termId, serverId: t.serverId, createdAt: t.createdAt })));
  const closeServerTerminals = (serverId) => {
    for (const [termId, t] of terminals) {
      if (t.serverId !== serverId) continue;
      terminals.delete(termId);
      t.stream.destroy();
      broadcast('terminal:closed', { termId });
    }
    broadcastSessions();
  };

  ipcMain.handle('terminal:open', wrap(async ({ id, cols, rows }) => {
    const cfg = getCfg(id);
    const conn = pool.get(cfg);
    const client = await new Promise((resolve, reject) => conn.connect().then(() => resolve(conn.client)).catch(reject));
    if (servers.find((s) => s.id === id) !== cfg) throw new Error(lang.t('serverMissing'));
    const termId = 'tm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    await new Promise((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols: cols || 80, rows: rows || 24 }, (err, stream) => {
        if (err) return reject(err);
        if (servers.find((s) => s.id === id) !== cfg) {
          stream.destroy();
          return reject(new Error(lang.t('serverMissing')));
        }
        // attached=false 期间输出进会话缓冲；挂接后实时广播。缓冲即会话记忆（切换/重开不丢）
        terminals.set(termId, { stream, serverId: id, buf: '', sequence: 0, attached: false, createdAt: Date.now() });
        stream.on('data', (d) => termData(termId, d.toString('utf8')));
        stream.stderr?.on?.('data', (d) => termData(termId, d.toString('utf8')));
        stream.on('close', () => {
          terminals.delete(termId);
          broadcast('terminal:closed', { termId });
          broadcastSessions();
        });
        resolve();
      });
    });
    broadcastSessions();
    return termId;
  }));
  // 挂接：返回累积缓冲（会话记忆回放），之后实时广播
  ipcMain.handle('terminal:attach', (_e, { termId }) => {
    const t = terminals.get(String(termId));
    const replay = t ? { data: t.buf, sequence: t.sequence } : null;
    if (t) t.attached = true;
    return replay;
  });
  // 脱离：切走 tab 时调用，会话与缓冲保留、后续输出继续进缓冲
  ipcMain.handle('terminal:detach', (_e, { termId }) => {
    const t = terminals.get(String(termId));
    if (t) t.attached = false;
    return true;
  });
  ipcMain.handle('terminal:write', (_e, { termId, data }) => {
    const t = terminals.get(String(termId));
    if (t) t.stream.write(String(data));
    return true;
  });
  ipcMain.handle('terminal:resize', (_e, { termId, cols, rows }) => {
    const t = terminals.get(String(termId));
    if (t) {
      try {
        t.stream.setWindow(Math.floor(Number(rows)) || 24, Math.floor(Number(cols)) || 80, 0, 0);
      } catch {
        /* noop */
      }
    }
    return true;
  });
  ipcMain.handle('terminal:close', (_e, { termId }) => {
    const t = terminals.get(String(termId));
    if (t) {
      try {
        t.stream.end();
      } catch {
        /* noop */
      }
      terminals.delete(String(termId));
      broadcastSessions();
    }
    return true;
  });
  ipcMain.handle('terminal:list', () => [...terminals.entries()].map(([termId, t]) => ({ termId, serverId: t.serverId, createdAt: t.createdAt })));

  // Compatibility reads/imports are backed by SQLite; the renderer no longer
  // owns persistence. Range queries only return bounded chart data.
  ipcMain.handle('history:load', async () => {
    const rows = await historyStore.request('load');
    for (const id of sources.sources.keys()) delete rows[id];
    return rows;
  });
  ipcMain.handle('history:save', (_e, map) => historyStore.request('save', map));
  ipcMain.handle('history:query', (_e, query) => queryHistory(query));

  // ============ 配置导出/导入（AES-256-GCM 口令加密） ============
  ipcMain.handle('config:export', wrap(async ({ passphrase }) => {
    const r = await dialog.showSaveDialog({ title: lang.t('export'), defaultPath: 'serverconsole-config.json' });
    if (r.canceled || !r.filePath) return '';
    const key = nodeCrypto.createHash('sha256').update(String(passphrase || '')).digest();
    const iv = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify(servers), 'utf8'), cipher.final(), cipher.getAuthTag()]);
    fs.writeFileSync(r.filePath, JSON.stringify({ sc_export: 1, iv: iv.toString('base64'), data: enc.toString('base64') }, null, 2), { mode: 0o600 });
    return r.filePath;
  }));
  ipcMain.handle('config:import', wrap(async ({ passphrase }) => {
    const r = await dialog.showOpenDialog({ title: lang.t('import'), properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return -1;
    const j = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (j.sc_export !== 1) throw new Error(lang.t('invalidConfig', { detail: 'ServerConsole JSON' }));
    const key = nodeCrypto.createHash('sha256').update(String(passphrase || '')).digest();
    const iv = Buffer.from(j.iv, 'base64');
    const buf = Buffer.from(j.data, 'base64');
    const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(buf.subarray(buf.length - 16));
    const plain = Buffer.concat([decipher.update(buf.subarray(0, buf.length - 16)), decipher.final()]).toString('utf8');
    const imported = JSON.parse(plain);
    if (!Array.isArray(imported)) throw new Error('Invalid server configuration list');
    if (imported.some((s) => s?.password || s?.passphrase)) await store.beforeEncrypt();
    const next = [...servers];
    let count = 0;
    for (const s of imported) {
      if (next.some((x) => x.name === s.name && x.host === s.host)) continue; // 重名同主机跳过
      const valid = validateServerCfg(s);
      next.push({ ...s, ...valid, id: 'srv_' + nodeCrypto.randomUUID() });
      count += 1;
    }
    persist(next);
    return count;
  }));

  // ============ 传输队列 ============
  transfers = new TransferManager({
    retainGroup: (id) => !syncPlanner || !devsync || devsync.batches.has(id) ||
      syncPlanner.runs.some((run) => run.id === id && ['copying', 'deleting'].includes(run.status)),
    getConn,
    endpointIdentity: (id, connection) => { const cfg = connection?.cfg || getCfg(id); return nodeCrypto.createHash('sha256').update(JSON.stringify([cfg.host, cfg.port || 22, cfg.username, cfg.proxyJump || ''])).digest('hex'); },
    storeFile: path.join(app.getPath('userData'), 'transfers.json'),
    knownHostsLine: hostkeys.knownHostsLine,
    notify: (t, isFail) => {
      if (!Notification.isSupported()) return;
      const kindText = t.kind === 'upload' ? lang.t('up') : t.kind === 'download' ? lang.t('down') : lang.t('relay');
      const title = isFail ? `${kindText}: ${t.name}` : lang.t('done', { name: t.name });
      const body = isFail
        ? (t.error || 'Unknown error').slice(0, 160)
        : t.size ? lang.t('size', { size: formatBytesHuman(t.size) }) : lang.t('doneShort');
      new Notification({ title, body, silent: !isFail }).show(); // 失败带系统提示音，完成静默
    },
  });
  transfers.onUpdate((t) => broadcast('transfer:update', t));

  // ============ 目录同步（预览 → 确认应用，复用 SyncPlanner） ============
  const { SyncPlanner } = require('./sync-planner.cjs');
  syncPlanner = new SyncPlanner({
    directory: app.getPath('userData'),
    getConnection: getConn,
    getServers: () => servers,
    transfers,
  });
  ipcMain.handle('sync:preview', wrap((req) => syncPlanner.preview(req || {})));
  ipcMain.handle('sync:apply', wrap((planId) => syncPlanner.apply(String(planId || ''))));
  ipcMain.handle('sync:list', () => syncPlanner.list());

  // ============ 保存即上传（Dev Sync，fs.watch + 去抖 + 复用 transfers 上传） ============
  const { DevSyncManager } = require('./devsync.cjs');
  devsync = new DevSyncManager({
    storeFile: path.join(app.getPath('userData'), 'syncpairs.json'),
    enqueue: (jobs) => transfers.addMany(jobs),
    getTask: (id) => transfers.getTask(id),
    getServers: () => servers,
  }).init();
  ipcMain.handle('devsync:list', wrap(() => devsync.list()));
  ipcMain.handle('devsync:save', wrap((pair) => devsync.save(pair || {})));
  ipcMain.handle('devsync:delete', wrap(({ id }) => devsync.delete(String(id || ''))));
  ipcMain.handle('devsync:toggle', wrap(({ id, enabled }) => devsync.toggle(String(id || ''), enabled !== false)));
  ipcMain.handle('devsync:pick', wrap(({ id }) => devsync.pickOnce(String(id || ''))));

  // ============ 运维工作台（任务/GPU 监视/告警规则/容器/模板，复用 WorkbenchManager） ============
  const { WorkbenchManager } = require('./workbench.cjs');
  const workbenchLocal = new WorkbenchManager({
    directory: app.getPath('userData'),
    getConnection: getConn,
    getServers: () => servers,
    historyQuery: queryHistory,
    researchRequest: async (method, payload) => {
      const monitor = method === 'runDiagnose' || method === 'runAppend' && payload.events?.length;
      try {
        const data = await historyStore.request(method, monitor ? { ...payload, deliveryPlan: notifications?.plan('training-anomaly') } : payload);
        if (monitor) notifications?.wake();
        return data;
      } catch (error) { if (error.code !== 'RUN_DELETED') historyError(error); throw error; }
    },
    onResource: recordResources,
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    },
    deliveryPlan: (type) => notifications?.plan(type),
    onEvent: (event) => {
      broadcast('workbench:event', { ...event, deliveryPlan: undefined });
      if (event.id) void notifications?.offer(event).catch(historyError);
    },
    // 用量统计：跨服务器聚合 history worker 里的 usage_minutes
    usageQuery: (rangeDays) => sources.usage(rangeDays, (query) => historyStore.request('usageReport', query)),
  });
  workbench = workbenchLocal;
  workbench.init();
  const { ProductivityManager } = require('./productivity.cjs');
  productivity = new ProductivityManager({
    directory: app.getPath('userData'), getServers: () => servers, getConnection: getConn,
    onImport: (result) => broadcast('configuration:import-result', result),
    exportState: () => ({ rules: workbench.data.rules, watches: workbench.data.watches, templates: workbench.data.templates }),
    importState: async ({ servers: importedServers, ...prepared }) => {
      workbench.stateFile.assertWritable();
      const next = [...servers], metadataChanges = [];
      for (const imported of importedServers) {
        const index = next.findIndex((item) => item.id === imported.id);
        const existing = next[index];
        const value = { ...imported, username: imported.username || 'root', authType: imported.authType === 'agent' ? 'agent' : imported.authType === 'key' && imported.keyPath ? 'key' : 'password' };
        const normalized = prepareServer(existing, value);
        if (existing) {
          // Configuration backups omit credentials. Never switch a saved authentication method on restore.
          const changed = { ...existing };
          for (const field of ['name', 'group', 'tags', 'color', 'notes', 'sshAlias']) if (value[field] !== undefined) changed[field] = normalized[field];
          next[index] = changed;
          metadataChanges.push({ index, existing, changed, before: { ...existing } });
        } else next.push(normalized);
      }
      const previousServers = servers, previousData = workbench.data;
      let serversWritten = false, workbenchWritten = false;
      const rollback = async () => {
        const errors = [];
        if (serversWritten) {
          for (const { existing, before } of metadataChanges) {
            for (const key of Object.keys(existing)) if (!Object.hasOwn(before, key)) delete existing[key];
            Object.assign(existing, before);
          }
          servers = previousServers;
          try { persist(previousServers); } catch (error) { errors.push(error); }
        }
        workbench.data = previousData;
        if (workbenchWritten) { try { workbench.persist(); } catch (error) { errors.push(error); } }
        if (errors.length) throw new AggregateError(errors, 'Backup rollback failed; restore the saved configuration before continuing.');
      };
      try {
        store.save(next); serversWritten = true;
        // Retain each live connection's config object across display-only changes.
        for (const { index, existing, changed } of metadataChanges) next[index] = Object.assign(existing, changed);
        servers = next;
        workbench.data = { ...previousData, ...prepared }; workbench.persist(); workbenchWritten = true;
        return rollback;
      } catch (error) {
        try { await rollback(); } catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Backup import and rollback failed'); }
        throw error;
      }
    },
  }).init();
  notifications = new NotificationService({ store: historyStore, settings: () => productivity.data.notification, onError: historyError });
  notifications.start();
  void notifications.recover(workbench.data.events).catch(historyError);
  ipcMain.handle('state:warnings', () => {
    const warnings = [workbench, productivity, cmdHistory, syncPlanner, devsync, transfers]
      .map((service) => service.stateFile.warning).filter(Boolean);
    if (snippetsFile.warning) warnings.push(snippetsFile.warning);
    if (forwardings?.stateFile.warning) warnings.push(forwardings.stateFile.warning);
    if (transfers.staging.journal.loadError) warnings.push({ file: 'transfers.json.staging.json', locked: true });
    const storage = store.info();
    if (storage.migrationError) warnings.push({ file: 'servers.json', locked: true, keychainLocked: storage.keychainLocked });
    return warnings;
  });
  ipcMain.handle('state:folder', wrap(async () => {
    const error = await require('electron').shell.openPath(app.getPath('userData'));
    if (error) throw new Error(error);
    return true;
  }));
  const manifestCaptures = new Set();
  ipcMain.handle('workbench:request', wrap(async (req) => {
    if (req?.operation === 'sourceGet') return sources.info(req.serverId);
    if (req?.operation === 'sourceSave') return sources.save(req);
    if (req?.operation === 'system' && sources.uses(req.serverId)) return sources.resources(req.serverId);
    if (req?.operation === 'eventList') {
      const local = await workbench.request(req);
      const remote = req.serverId ? await sources.events(req.serverId) : sources.deliveries();
      return [...local, ...remote].sort((a, b) => b.at - a.at).slice(0, 1000);
    }
    if (req?.operation === 'notificationList') {
      const limit = Math.max(1, Math.min(500, Math.floor(Number(req.limit) || 100)));
      const local = await historyStore.request('notificationList', { serverId: req.serverId || undefined, destination: notifications.destination(),
        alertsDestination: thresholdNotifications.destination(), limit });
      return [...local, ...sources.deliveries(req.serverId)].sort((a, b) => b.at - a.at).slice(0, limit);
    }
    if (req?.operation === 'notificationRetry') {
      const service = req.channel === 'alerts' ? thresholdNotifications : notifications;
      return service.retry(req.id, req.confirm === true);
    }
    if (req?.operation === 'notificationSave') {
      if ((req.settings || req.value || req).url) await store.beforeEncrypt();
      const result = await productivity.request(req);
      notifications.wake(); return result;
    }
    if (req?.operation === 'mlflow') return require('./mlflow.cjs').mlflow(await getConn(req.serverId), req);
    if (req?.operation === 'taskSave' && req.workspaceId && !productivity?.data.workspaces.some((workspace) => workspace.id === req.workspaceId && workspace.serverId === req.serverId)) throw new Error('Workspace belongs to a different server or no longer exists');
    if (['runList', 'runGet', 'runMetrics', 'runDelete', 'runManifestCapture', 'runManifestGet'].includes(req?.operation)) {
      if (req.operation === 'runList') return historyStore.request('runList', { serverId: req.serverId, workspaceId: req.workspaceId, limit: req.limit, metric: req.metric, minimum: req.minimum, maximum: req.maximum });
      const run = await historyStore.request('runGet', { id: req.id || req.runId });
      if (req.serverId && run.serverId !== req.serverId) throw new Error('Run belongs to a different server');
      if (req.operation === 'runGet') return run;
      if (req.operation === 'runManifestGet') return historyStore.request('runManifestGet', { runId: run.id, id: req.manifestId });
      if (req.operation === 'runManifestCapture') {
        if (manifestCaptures.has(run.id)) throw new Error('A snapshot is already in progress');
        manifestCaptures.add(run.id);
        try {
          const connection = await getConn(run.serverId);
          const manifest = await require('./reproducibility.cjs').collectManifest({
            run, dataIdentifier: req.dataIdentifier,
            exec: (command, timeout) => workbench.exec(run.serverId, command, timeout),
          });
          if (connection !== await getConn(run.serverId)) throw new Error('SSH destination changed during capture');
          return historyStore.request('runManifestSave', { runId: run.id, manifest });
        } finally { manifestCaptures.delete(run.id); }
      }
      if (req.operation === 'runDelete') { if (['starting', 'running', 'unknown'].includes(run.status)) throw new Error('Reconcile a live run before deleting it'); return workbench.deleteRun(run.id); }
      return historyStore.request('runMetrics', { runId: run.id, name: req.name, axis: req.axis, limit: req.limit });
    }
    if (req?.operation === 'serviceOpen') {
      const template = await workbench.request({ ...req, operation: 'serviceTemplate' });
      const existing = forwardings.list().find((rule) => rule.serverId === req.serverId && rule.localPort === template.localPort && rule.remoteHost === '127.0.0.1' && rule.remotePort === template.remotePort);
      if (!existing || existing.status !== 'listening') {
        const opened = await forwardings.upsert({ id: existing?.id, serverId: req.serverId, localPort: template.localPort, remoteHost: '127.0.0.1', remotePort: template.remotePort, enabled: true });
        if (!opened) throw new Error(lang.t('aborted'));
      }
      await require('electron').shell.openExternal(template.url); return template;
    }
    if (productivity && productivity.supports(req?.operation)) return productivity.request(req || {});
    return workbench.request(req || {});
  }));
  // 定时计划 tick：每 15 秒检查时间窗（按各服务器本地时间）；无启用的计划时零开销
  const tickQueues = () => {
    void workbench.recoverLaunches().then(() => workbench.queue.tickAll()).catch((error) => logError('task-queue', error));
  };
  const queueTimer = setInterval(tickQueues, 5000);
  queueTimer.unref?.(); backgroundTimers.push(queueTimer); tickQueues();
  const checkSlurm = () => { void workbench.slurm.pollAll().catch((error) => logError('slurm', error)); };
  const slurmTimer = setInterval(checkSlurm, 30000);
  slurmTimer.unref?.(); backgroundTimers.push(slurmTimer); checkSlurm();
  const scheduleTimer = setInterval(() => { void workbench.tickSchedules().catch(() => {}); }, 15000);
  scheduleTimer.unref?.();
  backgroundTimers.push(scheduleTimer);
  void workbench.tickSchedules().catch(() => {});
  // 日志监控 tick：每 30 秒拉取启用的 watcher；无 watcher 时零开销
  const logTimer = setInterval(() => { void workbench.tickLogs().catch(() => {}); }, 5000);
  logTimer.unref?.();
  backgroundTimers.push(logTimer);

  // 端口转发实例（handler 与 init 都用这个闭包）
  forwardings = new ForwardingManager({
    dataDir: app.getPath('userData'),
    getConn,
    onChange: (list) => broadcast('forwardings:changed', list),
  });
  const forwardingList = () => (forwardings ? forwardings.list() : []);

  ipcMain.handle('forwardings:list', () => forwardingList());
  ipcMain.handle('forwardings:upsert', wrap(async (rule) => {
    getCfg(rule.serverId);
    const id = await forwardings.upsert(rule);
    if (!id) throw new Error(lang.t('aborted'));
    return id;
  }));
  ipcMain.handle('forwardings:remove', wrap((id) => forwardings.remove(id)));
  ipcMain.handle('forwardings:start', wrap(async (id) => {
    const rule = forwardingList().find((r) => r.id === id);
    if (!rule) throw new Error(lang.t('serverMissing'));
    if (!await forwardings.start(rule)) throw new Error(lang.t('aborted'));
    return true;
  }));
  ipcMain.handle('forwardings:stop', wrap(async (id) => {
    if (!await forwardings.stop(id)) throw new Error(lang.t('aborted'));
    return true;
  }));

  ipcMain.handle('transfer:list', () => transfers.list());
  ipcMain.handle('transfer:pause', (_e, id) => transfers.pause(id));
  ipcMain.handle('transfer:cancel', (_e, id) => transfers.cancel(id));
  ipcMain.handle('transfer:resume', (_e, id) => transfers.resume(id, false));
  ipcMain.handle('transfer:retry', (_e, id) => transfers.resume(id, false)); // 重试=从断点续传，不删目标端文件
  ipcMain.handle('transfer:remove', (_e, id) => transfers.remove(id));
  ipcMain.handle('transfer:forget-legacy', (_e, id) => transfers.forgetLegacy(id));
  ipcMain.handle('transfer:clear', () => transfers.clearFinished());
  ipcMain.handle('transfer:pause-all', () => transfers.pauseAll());
  ipcMain.handle('transfer:resume-all', () => transfers.resumeAll());
  ipcMain.handle('transfer:cancel-many', (_e, ids) => transfers.cancelMany(ids));
  ipcMain.handle('transfer:retry-failed', () => transfers.retryFailed());
  ipcMain.handle('transfer:move', (_e, { id, dir }) => transfers.move(id, dir));
  ipcMain.handle('transfer:concurrency', (_e, n) => transfers.setConcurrency(n));
  ipcMain.handle('transfer:options', (_e, o) => {
    transfers.setOptions(o || {});
    return true;
  });

  // 上传：本地 → 远程。文件逐个建任务；目录建一个顶层任务，执行期边遍历边传（大目录不再阻塞入队）
  ipcMain.handle(
    'transfer:upload',
    wrap(async ({ id, localPaths, remoteDir, serverName }) => {
      const jobs = [];
      const gid = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      for (const lp of localPaths) {
        const st = await fs.promises.lstat(lp);
        const base = path.basename(lp);
        jobs.push({
          kind: 'upload',
          serverId: id,
          serverName,
          srcLocal: lp,
          dstRemote: posixJoin(remoteDir, base),
          name: base,
          size: st.isDirectory() ? 0 : st.size,
          groupId: gid,
        });
      }
      return transfers.addMany(jobs);
    }),
  );

  // 下载：远程 → 本地。文件逐个建任务；目录建一个顶层任务，执行期边遍历边传
  ipcMain.handle(
    'transfer:download',
    wrap(async ({ id, items, localDir, serverName }) => {
      await getConn(id);
      const jobs = [];
      const gid = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      for (const item of transferEntries(items, { local: true })) {
        const isDir = item.type === 'dir' || item.linkToDir;
        jobs.push({
          kind: 'download',
          serverId: id,
          serverName,
          srcRemote: item.path,
          dstLocal: path.join(localDir, item.name),
          name: item.name,
          size: isDir ? 0 : item.size || 0,
          groupId: gid,
        });
      }
      return transfers.addMany(jobs);
    }),
  );

  // 服务器互传：A 的文件/文件夹 → B。入队不做全量遍历（大目录会很慢），
  // 每个顶层项建一个任务，目录在执行期边遍历边传
  ipcMain.handle(
    'transfer:relay',
    wrap(async ({ srcId, dstId, items, dstDir, srcName, dstName, ignoreExisting }) => {
      await getConn(srcId);
      await getConn(dstId);
      const jobs = [];
      for (const item of transferEntries(items)) {
        const gid = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        jobs.push({
          kind: 'relay',
          serverId: srcId,
          peerId: dstId,
          serverName: srcName,
          peerName: dstName,
          srcRemote: item.path,
          dstRemote: posixJoin(dstDir, item.name),
          name: item.name,
          size: item.size || 0,
          groupId: gid,
          ignoreExisting: !!ignoreExisting,
        });
      }
      return transfers.addMany(jobs);
    }),
  );
}

// A jump host may use only its own saved credentials.
function resolveJump(cfg) {
  const raw = String(cfg.proxyJump || '').trim();
  if (!raw) return null;
  let user = '';
  let hostPort = raw;
  const at = raw.lastIndexOf('@');
  if (at >= 0) {
    user = raw.slice(0, at);
    hostPort = raw.slice(at + 1);
  }
  let host = hostPort;
  let port = 22;
  const colon = hostPort.lastIndexOf(':');
  if (colon >= 0) {
    const p = Number(hostPort.slice(colon + 1));
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      host = hostPort.slice(0, colon);
      port = p;
    }
  }
  const matches = servers.filter((s) => s.host === host && (s.port || 22) === port && (!user || s.username === user));
  if (matches.length !== 1) throw new Error(lang.t('serverMissing') + ' (' + host + ')');
  const base = matches[0];
  return {
    host,
    port,
    username: user || base.username,
    authType: base.authType || 'password',
    password: base.password,
    keyPath: base.keyPath,
    passphrase: base.passphrase,
    agentPath: base.agentPath,
  };
}

// Interactive authentication expires without submitting stored credentials.
const pendingInteractive = new Map();
function handleInteractive({ name, prompts }) {
  const reqId = `ki_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  broadcast('ssh:keyboard-interactive', { reqId, title: name || lang.t('auth'), prompts });
  return new Promise((resolve, reject) => {
    pendingInteractive.set(reqId, { resolve });
    setTimeout(() => {
      if (pendingInteractive.has(reqId)) {
        pendingInteractive.delete(reqId);
        reject(new Error(lang.t('authTimeout')));
      }
    }, 120000);
  });
}

async function init() {
  const userData = app.getPath('userData');
  try { new (require('./configuration-transaction.cjs').ConfigurationTransaction)(userData).recover(); }
  catch { throw Object.assign(new Error('Configuration import recovery failed'), { code: 'CONFIG_RECOVERY_FAILED' }); }
  const profile = require('./profile-key.cjs').profileKey(userData);
  if (profile.needsMigration() && safeStorage.isEncryptionAvailable()) {
    // The synchronous migration paths keep originals read-only on timeout.
    try { await profile.wait(); } catch { logError('profile', 'Waiting for a persisted encryption key timed out'); }
  }
  historyStore = new HistoryStore(userData, historyError);
  historyWriter = new HistoryWriter({ store: historyStore, onError: historyError });
  historyTimer = setInterval(() => { enqueueHistory(aggregator.flush(Date.now() - 1000)); }, 1000);
  historyTimer.unref?.();
  store.init({ dataDir: userData, safeStorage, profile });
  audit.init(userData);
  hostkeys.init(userData);
  setHostKeyChecker(hostkeys.makeVerifier()); // 所有出站 SSH 连接启用 TOFU 指纹校验
  setJumpResolver(resolveJump);
  setInteractiveHandler(handleInteractive);
  servers = store.load();
  sources = new (require('./monitoring/sources.cjs').MonitoringSources)({
    directory: userData, getServers: () => servers, getConnection: getConn, credentials: store,
    onChange: (id) => { clearTelemetry(id); tick(); },
    onSample: receiveCollector, onError: (error) => logError('collector', error),
  }).init();
  registerIpc();
  sources.start(); start();
  const healthTimer = setInterval(() => {
    if (!workbench) return;
    for (const cfg of servers) {
      const last = workbench.snapshots.get(cfg.id);
      if (last && !sources.uses(cfg.id) && last.status !== 'online') workbench.consumeSnapshot({ ...last, collectedAt: Date.now() });
    }
  }, 1000);
  healthTimer.unref?.(); backgroundTimers.push(healthTimer);
  watchDefaultConfig();
  // 恢复启用的端口转发规则（异步，不阻塞启动）
  forwardings.startAll().catch((e) => logError('forwardings startAll', e));
}

module.exports = {
  // 手机状态页数据源：各服务器 GPU/显存/温度摘要 + 活跃传输 + 最近告警事件（纯只读，无凭据）
  statusSnapshot: () => ({
    generatedAt: Date.now(),
    servers: servers.map((cfg) => serverSummary(cfg.name, workbench?.snapshots.get(cfg.id), intervalMs)),
    transfers: (transfers ? transfers.list() : []).slice(0, 20).map((t) => ({
      name: redact(t.name),
      kind: t.kind,
      active: ['running', 'queued', 'verifying', 'pending', 'starting'].includes(t.status),
      percent: t.size > 0 ? Math.min(100, (t.transferred / t.size) * 100) : 0,
      status: t.status,
    })),
    events: ((workbench && workbench.data && workbench.data.events) || []).slice(0, 10).map(publicEvent),
  }),
  init, hasActiveTransfers: () => (transfers ? transfers.hasActive() : false),
  shutdown: async () => { sources?.close(); scheduler.stop(); if (historyTimer) clearInterval(historyTimer); for (const timer of backgroundTimers) clearInterval(timer); devsync?.stopAll(); syncPlanner?.close(); await transfers?.flush(); productivity?.close(); workbench?.close(); await Promise.all([notifications?.close(), thresholdNotifications?.close()]); enqueueHistory(aggregator.flushAll()); await historyWriter?.close(); await historyStore?.close(); } };
