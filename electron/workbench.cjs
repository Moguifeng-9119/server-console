const { StateFile, validWorkbench } = require('./state-file.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { Worker } = require('node:worker_threads');
const { redact } = require('./redaction.cjs');
const { TaskQueue } = require('./task-queue.cjs');
const { SlurmManager } = require('./slurm.cjs');
const { workbenchItem } = require('./workbench-items.cjs');

function runLogWorker(lines, patterns, mode, trackLoss, context = null, onTraining = null) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'log-parser-worker.cjs'));
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); void worker.terminate();
      if (error) reject(error); else resolve(result);
    };
    let timer = setTimeout(() => finish(new Error('Log parser could not start')), 10000);
    worker.once('error', (error) => finish(error));
    const processingBudget = () => { clearTimeout(timer); timer = setTimeout(() => finish(null, { hitIndices: [], progress: [], timedOut: true }), 1500); };
    worker.on('message', (result) => {
      if (settled) return;
      if (result.type !== 'training') { finish(null, { ...result, timedOut: false }); return; }
      if (!onTraining) { finish(new Error('Unexpected training batch')); return; }
      clearTimeout(timer); timer = setTimeout(() => finish(new Error('Training storage batch timed out')), 30000);
      void Promise.resolve().then(() => onTraining(result)).then(() => { if (!settled) { processingBudget(); worker.postMessage({ ack: true }); } }, (error) => finish(error));
    });
    worker.once('online', () => {
      if (settled) return;
      processingBudget();
      worker.postMessage({ lines, patterns, mode, trackLoss, context });
    });
  });
}
async function parseLogInWorker(lines, patterns, mode, trackLoss, context = null, onTraining = null) {
  if (!lines.length || (!patterns.length && !trackLoss)) return { hits: [], progress: [], disabledPatterns: [], timedOut: false };
  const indices = new Set(), disabledPatterns = [];
  const groups = mode === 'regex' ? patterns.map((pattern) => [pattern]) : patterns.length ? [patterns] : [];
  for (const group of groups) {
    const result = await runLogWorker(lines, group, mode, false);
    if (result.timedOut) { if (mode === 'regex') disabledPatterns.push(group[0]); else return { hits: [], progress: [], disabledPatterns: [], timedOut: true }; }
    else for (const index of result.hitIndices) indices.add(index);
  }
  const parsed = trackLoss ? await runLogWorker(lines, [], 'literal', true, context, onTraining) : { progress: [], timedOut: false };
  if (parsed.timedOut) return { hits: [], progress: [], disabledPatterns: [], timedOut: true };
  return { hits: [...indices].sort((a, b) => a - b).slice(-20).map((index) => lines[index]), progress: parsed.progress, disabledPatterns, timedOut: false };
}

const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
const text = (value, max = 4096) => String(value ?? '').slice(0, max);
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const pidOf = (value) => { const pid = Number(value); if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid process ID'); return pid; };
const portOf = (value) => { const port = Number(value); if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port'); return port; };
const idOf = (value) => { const id = String(value || ''); if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('Invalid item ID'); return id; };
const taskPath = (id) => '"$HOME"/.local/state/serverconsole/tasks/' + quote(idOf(id));
const clone = (value) => JSON.parse(JSON.stringify(value));

// ===== 定时计划（时间窗）辅助：纯函数，供测试直接导入 =====
const CLOCK_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (value) => { const [h, m] = String(value).split(':').map(Number); return h * 60 + m; };
const dayShift = (date, delta) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const weekdayOf = (date) => new Date(date + 'T00:00:00Z').getUTCDay();

// 服务器时钟解析：date '+%F %H:%M' 输出 → { date: 'YYYY-MM-DD', minutes: 当日分钟数 }
function parseClock(output) {
  const m = String(output).trim().match(CLOCK_RE);
  if (!m) throw new Error('Server clock unavailable');
  return { date: m[1], minutes: Number(m[2]) * 60 + Number(m[3]) };
}

// 窗口判定：inside 含起点不含终点；跨夜窗口（start > end）的 occurrenceKey 归属窗口开始那天。
// days（0=周日…6=周六）按 occurrenceKey 的星期过滤；空数组视为每天。
function windowState(schedule, serverDate, serverMinutes) {
  const start = minutesOf(schedule.start), end = minutesOf(schedule.end), now = serverMinutes;
  let inside, occurrenceKey;
  if (start < end) { inside = now >= start && now < end; occurrenceKey = serverDate; }
  else { inside = now >= start || now < end; occurrenceKey = now >= start ? serverDate : dayShift(serverDate, -1); }
  const days = Array.isArray(schedule.days) && schedule.days.length ? schedule.days : [0, 1, 2, 3, 4, 5, 6];
  if (inside && !days.includes(weekdayOf(occurrenceKey))) inside = false;
  return { inside, occurrenceKey };
}

// schedule 入参校验与归一化；windowUnchanged 时保留 lastOccurrence/lastStartAt（防改名后同窗重复启动）
function normalizeSchedule(input, previous) {
  if (input == null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid schedule');
  const start = String(input.start || ''), end = String(input.end || '');
  if (!TIME_RE.test(start) || !TIME_RE.test(end)) throw new Error('Schedule window must use HH:MM');
  if (start === end) throw new Error('Schedule window start and end must differ');
  const rawDays = input.days == null ? [] : [...new Set((Array.isArray(input.days) ? input.days : [input.days]).map(Number))];
  const days = rawDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
  if (days.length !== rawDays.length) throw new Error('Schedule weekdays must be between 0 and 6');
  if (!days.length) days.push(0, 1, 2, 3, 4, 5, 6);
  const schedule = { start, end, days, enabled: input.enabled !== false };
  if (previous && previous.start === start && previous.end === end && JSON.stringify(previous.days) === JSON.stringify(days)) {
    schedule.lastOccurrence = previous.lastOccurrence;
    schedule.lastStartAt = previous.lastStartAt;
  }
  return schedule;
}

/** Parse Linux procfs counters and POSIX df output, retaining unsupported values. */
function parseSystem(stdout, previous, at = Date.now()) {
  const blocks = {}; let section = '';
  for (const line of stdout.split(/\r?\n/)) { if (/^__SC_[A-Z]+__$/.test(line)) { section = line; blocks[section] = []; } else if (section) blocks[section].push(line); }
  const capacity = (key) => (blocks[key] || []).slice(1).filter(Boolean).flatMap((line) => {
    const m = line.match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/);
    return m ? [{ device: m[1], total: +m[2], used: +m[3], available: +m[4], percent: +m[5], mount: m[6] }] : [];
  });
  const disks = (blocks.__SC_DISK__ || []).flatMap((line) => { const f = line.trim().split(/\s+/); return f.length >= 14 && !/^(loop|ram)/.test(f[2]) ? [{ device: f[2], readBytes: +f[5] * 512, writeBytes: +f[9] * 512, busyMs: +f[12] }] : []; });
  const networks = (blocks.__SC_NET__ || []).flatMap((line) => { const p = line.indexOf(':'); if (p < 0) return []; const f = line.slice(p + 1).trim().split(/\s+/); return f.length >= 16 ? [{ device: line.slice(0, p).trim(), receiveBytes: +f[0], transmitBytes: +f[8], receiveErrors: +f[2], transmitErrors: +f[10] }] : []; });
  const elapsed = previous ? (at - previous.at) / 1000 : 0;
  const rate = (current, old, key) => elapsed > 0 && elapsed <= 120 && old && current[key] >= old[key] ? (current[key] - old[key]) / elapsed : null;
  return { at, platform: (blocks.__SC_OS__ || []).join('').trim(), capabilities: { procfs: Boolean(blocks.__SC_DISK__?.length), containers: (blocks.__SC_CAP__ || []).filter(Boolean), ratesReady: elapsed > 0 && elapsed <= 120 },
    filesystems: capacity('__SC_DF__').map((d) => ({ ...d, total: d.total * 1024, used: d.used * 1024, available: d.available * 1024 })), inodes: capacity('__SC_INODE__'),
    disks: disks.map((d) => { const old = previous?.disks.find((o) => o.device === d.device); return { ...d, readBytesPerSecond: rate(d, old, 'readBytes'), writeBytesPerSecond: rate(d, old, 'writeBytes'), busyPercent: elapsed > 0 && elapsed <= 120 && old && d.busyMs >= old.busyMs ? Math.min(100, (d.busyMs - old.busyMs) / (elapsed * 10)) : null }; }),
    networks: networks.map((d) => { const old = previous?.networks.find((o) => o.device === d.device); return { ...d, receiveBytesPerSecond: rate(d, old, 'receiveBytes'), transmitBytesPerSecond: rate(d, old, 'transmitBytes') }; }) };
}

const SYSTEM_COMMAND = "printf '__SC_OS__\\n'; uname -s; printf '__SC_DF__\\n'; LC_ALL=C df -Pk; printf '__SC_INODE__\\n'; LC_ALL=C df -Pi; printf '__SC_DISK__\\n'; cat /proc/diskstats 2>/dev/null; printf '__SC_NET__\\n'; cat /proc/net/dev 2>/dev/null; printf '__SC_CAP__\\n'; for c in docker podman tmux python3; do command -v \"$c\" >/dev/null 2>&1 && printf '%s\\n' \"$c\"; done; true";

/** Local persisted workspaces and explicitly requested remote tools. */
class WorkbenchManager {
  constructor({ directory, collector = false, getConnection, getServers = () => [], notify = (_title, _body) => {}, onEvent = (_event) => {}, deliveryPlan = (_type) => undefined, historyQuery = null, usageQuery = null, researchRequest = null, onResource = (_serverId, _value) => {}, resourceConcurrency = 4, now = Date.now }) {
    this.file = path.join(directory, collector ? 'collector-alerts.json' : 'workbench.json'); this.getConnection = getConnection; this.getServers = getServers; this.notify = notify; this.onEvent = onEvent; this.deliveryPlan = deliveryPlan; this.historyQuery = historyQuery; this.usageQuery = usageQuery;
    this.stateFile = new StateFile(this.file);
    this.queue = new TaskQueue(this);
    this.slurm = new SlurmManager(this);
    this.data = { version: 1, tasks: [], queues: [], slurm: [], watches: [], rules: [], events: [], templates: [], logs: [], env: [] }; this.previous = new Map(); this.snapshots = new Map(); this.progress = new Map(); this.running = new Set(); this.closed = false; this.taskPollAt = new Map();
    this.clockCache = new Map(); // serverId -> { at, date, minutes }（服务器本地时钟，10s 缓存）
    this.logInFlight = new Map(); this.statusInFlight = new Map(); this.stopping = new Set();
    this.researchRequest = researchRequest;
    this.onResource = onResource; this.resourceNow = now; this.resourceConcurrency = Math.max(1, Math.min(16, Math.floor(Number(resourceConcurrency) || 4)));
    this.resourceIdentities = new Map(); this.resourceInFlight = new Map(); this.resourceFailures = new Map(); this.resourceQueue = []; this.resourceActive = 0; this.resourceBusyHosts = new Set();
  }
  init() {
    const saved = this.stateFile.load(validWorkbench);
    if (!saved) return this;
    for (const key of ['tasks', 'queues', 'slurm', 'watches', 'rules', 'events', 'templates', 'logs', 'env']) {
      if (Array.isArray(saved[key])) this.data[key] = saved[key];
    }
    for (const rule of this.data.rules) {
      if (rule.metric === 'offline') Object.assign(rule, { threshold: 1, recovery: 0, direction: 'above' });
    }
    for (const queue of this.data.queues) {
      if (this.data.tasks.some((task) => task.pendingLaunch && queue.ids.includes(task.id))) {
        queue.paused = true; queue.reason = 'launch'; queue.revision++;
      }
    }
    // A process exit during SSH may have lost the reply. Query Slurm by the
    // marker that was committed before sending, without resubmitting anything.
    for (const record of this.data.slurm) if (record.status === 'submitting') record.status = 'unknown';
    return this;
  }
  persist() { this.stateFile.write(this.data); }
  close() { this.closed = true; for (const job of this.resourceQueue.splice(0)) { job.reject(new Error('Workbench is closed')); this.resourceInFlight.delete(job.serverId); } if (!this.stateFile.warning?.locked) this.persist(); }
  checkServer(id) { if (!this.getServers().some((s) => s.id === id)) throw new Error('Server no longer exists'); }
  server(id) { this.checkServer(id); return this.getConnection(id); }
  async exec(serverId, command, timeout = 15000) { if (this.closed) throw new Error('Workbench is closed'); const connection = await this.server(serverId); const result = await connection.exec(command, timeout); if (result.code !== 0 || result.signal) throw new Error(text(result.stderr || 'Remote command failed: ' + (result.signal || result.code), 2000)); if (Buffer.byteLength(result.stdout || '') > 8 * 1024 * 1024) throw new Error('Remote result exceeds 8 MiB'); return result.stdout || ''; }
  forgetServer(serverId) {
    for (const cache of [this.snapshots, this.clockCache, this.taskPollAt, this.resourceIdentities, this.resourceInFlight, this.resourceFailures, this.previous]) cache.delete(serverId);
    for (const item of this.data.watches) if (item.serverId === serverId) this.progress.delete('watch:' + item.id);
    for (const rule of this.data.rules) this.progress.delete('rule:' + rule.id + ':' + serverId);
  }
  resourceIdentity(serverId) {
    const cfg = this.getServers().find((item) => item.id === serverId);
    if (!cfg) throw new Error('Server no longer exists');
    return crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex');
  }
  observeResources(serverId, { maxAgeMs = 2000 } = {}) {
    if (this.closed) return Promise.reject(new Error('Workbench is closed'));
    let identity;
    try { identity = this.resourceIdentity(serverId); } catch (error) { return Promise.reject(error); }
    if (this.resourceIdentities.get(serverId) !== identity) {
      this.previous.delete(serverId); this.resourceFailures.delete(serverId); this.resourceIdentities.set(serverId, identity);
    }
    const active = this.resourceInFlight.get(serverId);
    if (active?.identity === identity) return active.promise;
    const cached = this.previous.get(serverId), age = this.resourceNow() - (cached?.at || 0);
    const maxAge = Math.max(0, Math.min(60000, Number(maxAgeMs) || 0));
    if (cached && age >= 0 && age < maxAge) return Promise.resolve(cached);
    const failed = this.resourceFailures.get(serverId);
    if (failed && this.resourceNow() - failed.at < 5000) return Promise.reject(failed.error);
    if (this.resourceQueue.length >= 128) return Promise.reject(new Error('Resource sampling queue is full'));
    let resolve, reject;
    const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
    const job = { serverId, identity, promise, resolve, reject };
    this.resourceInFlight.set(serverId, job); this.resourceQueue.push(job); this.pumpResources(); return promise;
  }
  pumpResources() {
    while (!this.closed && this.resourceActive < this.resourceConcurrency && this.resourceQueue.length) {
      const next = this.resourceQueue.findIndex((item) => !this.resourceBusyHosts.has(item.serverId));
      if (next < 0) break;
      const [job] = this.resourceQueue.splice(next, 1); this.resourceActive++; this.resourceBusyHosts.add(job.serverId);
      void (async () => {
        try {
          if (this.resourceInFlight.get(job.serverId) !== job || this.resourceIdentity(job.serverId) !== job.identity) throw new Error('Resource source changed');
          const output = await this.exec(job.serverId, SYSTEM_COMMAND, 15000);
          if (this.closed) throw new Error('Workbench is closed');
          if (this.resourceInFlight.get(job.serverId) !== job || this.resourceIdentity(job.serverId) !== job.identity || this.resourceIdentities.get(job.serverId) !== job.identity) throw new Error('Resource source changed');
          if (!output.includes('__SC_OS__\n') || !output.includes('__SC_DF__\n') || !output.includes('__SC_NET__\n')) throw new Error('Unsupported resource response');
          const value = parseSystem(output, this.previous.get(job.serverId), this.resourceNow());
          if (!value.platform) throw new Error('Resource platform is unavailable');
          this.previous.set(job.serverId, value); this.resourceFailures.delete(job.serverId);
          await this.onResource(job.serverId, value); job.resolve(value);
        } catch (error) {
          if (!this.closed && this.resourceInFlight.get(job.serverId) === job && this.resourceIdentities.get(job.serverId) === job.identity) this.resourceFailures.set(job.serverId, { at: this.resourceNow(), error });
          job.reject(error);
        } finally {
          if (this.resourceInFlight.get(job.serverId) === job) this.resourceInFlight.delete(job.serverId);
          this.resourceActive--; this.resourceBusyHosts.delete(job.serverId); this.pumpResources();
        }
      })();
    }
  }
  event(type, serverId, title, body, extra = {}) { const item = { id: crypto.randomUUID(), type, deliveryPlan: this.deliveryPlan(type), serverId, title: redact(title), body: redact(body), at: Date.now(), ...extra }; this.data.events.unshift(item); this.data.events = this.data.events.slice(0, 1000); this.persist(); this.onEvent(item); Promise.resolve().then(() => this.notify(item.title, item.body)).catch((error) => this.onEvent({ type: 'notification-error', error: String(error), at: Date.now() })); return item; }
  async diagnoseRuns(serverId, sample) {
    if (!this.researchRequest || this.closed) return;
    for (const task of this.data.tasks.filter((item) => item.serverId === serverId && item.status === 'running' && item.remoteId && !item.runDeleted)) {
      const log = this.data.logs.find((item) => item.runId === task.remoteId && item.enabled !== false && !item.lastError && !item.backlogBytes && item.lastPollAt <= sample.at && sample.at - item.lastPollAt <= 30000);
      if (!log) continue;
      const key = 'diagnose:' + task.remoteId; if (this.running.has(key)) continue;
      this.running.add(key);
      try { await this.researchRequest('runDiagnose', { runId: task.remoteId, at: sample.at, filesystems: sample.filesystems, physicalCwd: task.physicalCwd }); }
      catch (error) { if (error.code === 'RUN_DELETED') this.detachDeletedRun(task.remoteId); else throw error; }
      finally { this.running.delete(key); }
    }
  }
  quiet(rule, at) { if (!rule.quietStart || !rule.quietEnd || rule.quietStart === rule.quietEnd) return false; const d = new Date(at); const now = d.getHours() * 60 + d.getMinutes(); const minutes = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; }; const start = minutes(rule.quietStart), end = minutes(rule.quietEnd); return start < end ? now >= start && now < end : now >= start || now < end; }
  consumeSnapshot(snapshot) {
    if (this.closed || !snapshot?.id) return;
    const at = Number(snapshot.collectedAt) || Date.now(); const prior = this.snapshots.get(snapshot.id);
    if (prior && at < (Number(prior.collectedAt) || 0) && !prior.monitoring?.sourceError) return;
    this.snapshots.set(snapshot.id, snapshot);
    const gpuMaxAge = Math.max(5000, (snapshot.monitoring?.effectiveIntervalMs || 2000) * 4);
    const laneAt = (lane) => snapshot.monitoring?.laneHealth?.[lane]?.healthy === false ? null : snapshot.laneTimestamps?.[lane] ?? (!snapshot.lastLane || snapshot.lastLane === lane ? at : null);
    const freshAt = (observedAt, maxAge = gpuMaxAge) => Number.isFinite(observedAt) && observedAt <= at + 1000 && at - observedAt <= maxAge;
    const gpuAt = (g) => g.observedAt ?? laneAt('gpu');
    const available = (g, metric) => !g.unavailableMetrics?.includes(metric) && typeof g[metric] === 'number' && Number.isFinite(g[metric]);
    if (at - (this.taskPollAt.get(snapshot.id) || 0) > 10000) {
      this.taskPollAt.set(snapshot.id, at);
      for (const task of this.data.tasks.filter((item) => item.serverId === snapshot.id && item.remoteId && (['starting', 'running', 'unknown'].includes(item.status) || item.runError || item.logError || item.stateError || item.completionPending))) {
        if (this.running.has('poll:' + task.id)) continue;
        this.running.add('poll:' + task.id);
        void this.taskStatus(task.id).catch(() => { /* keep unknown remote status until a successful probe */ }).finally(() => this.running.delete('poll:' + task.id));
      }
    }
    if (snapshot.monitoring?.alertsManaged || snapshot.monitoring?.sourceError) return;
    for (const watch of this.data.watches.filter((w) => w.enabled && w.serverId === snapshot.id && (!snapshot.lastLane || snapshot.lastLane === 'gpu'))) {
      const key = 'watch:' + watch.id, state = this.progress.get(key) || { since: null, lastAt: 0 };
      const candidates = snapshot.status === 'online' ? (snapshot.gpus || []).filter((g) => available(g, 'memTotal') && available(g, 'memUsed') && g.memTotal > 0 && freshAt(laneAt('gpu')) && freshAt(gpuAt(g)) && (!watch.model || g.name.toLowerCase().includes(watch.model.toLowerCase())) && g.memTotal - g.memUsed >= watch.minFreeGiB * 1024) : [];
      // Keep tracking the same qualifying card when stream row order changes.
      const gpu = candidates.find((g) => (g.uuid || g.index) === state.gpu) || candidates[0];
      if (!gpu) { state.since = null; state.gpu = null; this.progress.set(key, state); continue; }
      const observedAt = gpuAt(gpu), identity = gpu.uuid || gpu.index;
      if (state.gpu !== identity || observedAt - state.lastAt > Math.max(15000, gpuMaxAge)) state.since = null;
      if (state.gpu === identity && observedAt <= state.lastAt) continue;
      state.gpu = identity; if (state.since === null) state.since = observedAt;
      state.lastAt = observedAt; this.progress.set(key, state);
      if (observedAt - state.since >= watch.durationSeconds * 1000) { watch.enabled = false; watch.firedAt = at; this.event('gpu-available', snapshot.id, 'GPU available', `${gpu.name} · GPU ${gpu.index} · ${((gpu.memTotal - gpu.memUsed) / 1024).toFixed(1)} GiB free`, { watchId: watch.id }); }
    }
    for (const rule of this.data.rules.filter((r) => r.enabled && (!r.serverId || r.serverId === snapshot.id))) {
      if (rule.metric === 'offline' && !['online', 'offline', 'auth', 'timeout'].includes(snapshot.status)) continue;
      if (snapshot.lastLane && rule.metric !== 'offline' && snapshot.lastLane !== (rule.metric === 'cpuUsage' ? 'system' : 'gpu') && rule.metric !== 'occupiedIdle') continue;
      const key = 'rule:' + rule.id + ':' + snapshot.id;
      const state = this.progress.get(key) || { active: false, notified: 0, devices: new Map() };
      const gs = snapshot.gpus || [], lane = rule.metric === 'cpuUsage' ? 'system' : 'gpu';
      let observations = rule.metric === 'offline' ? [{ id: 'status', value: snapshot.status === 'online' ? 0 : 1, at }] : rule.metric === 'cpuUsage' ? [{ id: 'cpu', value: snapshot.cpuUsage, at: laneAt('system') }] : rule.metric === 'occupiedIdle'
        ? gs.map((g) => {
          const known = available(g, 'util') && available(g, 'memUsed') && available(g, 'memTotal') && g.memTotal > 0;
          const value = known ? Number(g.util < rule.threshold && g.memUsed / g.memTotal * 100 > rule.recovery) : null;
          const owners = freshAt(laneAt('processes'), 15000) ? g.procs || [] : [];
          return { id: g.uuid || String(g.index), at: gpuAt(g), value, users: [...new Set(owners.map((p) => p.user).filter(Boolean))].slice(0, 4) };
        })
        : gs.map((g) => ({ id: g.uuid || String(g.index), at: gpuAt(g), value: rule.metric === 'temperature' ? available(g, 'temp') ? g.temp : null : rule.metric === 'gpuUtil' ? available(g, 'util') ? g.util : null : available(g, 'memUsed') && available(g, 'memTotal') && g.memTotal > 0 ? g.memUsed / g.memTotal * 100 : null }));
      const expectedCount = observations.length;
      if (rule.metric !== 'offline' && (snapshot.status !== 'online' || !freshAt(laneAt(lane)))) observations = [];
      observations = observations.filter((o) => typeof o.value === 'number' && Number.isFinite(o.value) && freshAt(o.at));
      const live = new Set(observations.map((o) => o.id));
      for (const id of state.devices.keys()) if (!live.has(id)) state.devices.delete(id);
      const hit = (value) => rule.metric === 'occupiedIdle' ? value === 1 : rule.direction === 'below' ? value <= rule.threshold : value >= rule.threshold;
      for (const observation of observations) {
        const previous = state.devices.get(observation.id);
        if (previous && observation.at <= previous.lastAt) continue;
        const since = hit(observation.value) ? previous?.since != null && observation.at - previous.lastAt <= Math.max(15000, gpuMaxAge) ? previous.since : observation.at : null;
        state.devices.set(observation.id, { since, lastAt: observation.at });
      }
      const values = observations.map((o) => o.value);
      const recovered = values.length > 0 && values.length === expectedCount && values.every((v) => rule.metric === 'occupiedIdle' ? v === 0 : rule.direction === 'below' ? v >= rule.recovery : v <= rule.recovery);
      if (state.active && recovered && !values.some(hit)) { state.active = false; this.event('rule-recovered', snapshot.id, rule.name + ' · recovered', 'The recovery threshold was reached.', { ruleId: rule.id }); }
      const sustained = observations.some((o) => { const d = state.devices.get(o.id); return hit(o.value) && d?.since != null && o.at - d.since >= rule.durationSeconds * 1000; });
      if (!state.active && sustained && (!state.notified || at - state.notified >= rule.cooldownSeconds * 1000) && !this.quiet(rule, at)) { state.active = true; state.notified = at;
        const idle = rule.metric === 'occupiedIdle' ? observations.filter((o) => hit(o.value)).map((o) => ({ card: gs.find((g) => (g.uuid || String(g.index)) === o.id)?.index, users: o.users })) : null;
        this.event('rule-triggered', snapshot.id, rule.name, rule.metric === 'occupiedIdle' && idle ? `Occupied but idle: ${idle.filter((x) => x.card != null).map((x) => 'GPU ' + x.card + (x.users?.length ? ' (' + x.users.join(',') + ')' : '')).join(', ')}` : `${rule.metric}: ${values.join(', ')}`, { ruleId: rule.id }); }
      this.progress.set(key, state);
    }
  }
  commitLists(patch) {
    const previous = this.data;
    this.data = { ...previous, ...patch };
    try { this.persist(); } catch (error) { this.data = previous; throw error; }
  }
  resetProgress(kind, id) {
    if (kind === 'watches') this.progress.delete('watch:' + id);
    if (kind === 'rules') for (const key of this.progress.keys()) if (key.startsWith('rule:' + id + ':')) this.progress.delete(key);
  }
  upsert(kind, item) {
    const id = item.id ? idOf(item.id) : crypto.randomUUID();
    const items = this.data[kind].slice();
    if (kind === 'logs' && items.length >= 500 && !item.id) {
      const oldest = items.findIndex((log) => log.automatic && log.completedAt && !log.enabled);
      if (oldest >= 0) items.splice(oldest, 1);
    }
    const index = items.findIndex((o) => o.id === id);
    if (index < 0 && items.length >= 500) throw new Error('Workspace item limit reached');
    const value = { ...item, id };
    items[index < 0 ? items.length : index] = value;
    this.commitLists({ [kind]: items });
    this.resetProgress(kind, id);
    return clone(value);
  }
  async saveLog(r, sid, automatic = false) {
    this.checkServer(sid);
    const path = text(r.path, 4096).trim();
    if (!path.startsWith('/') || /[\0\r\n]/.test(path)) throw new Error('An absolute log path is required');
    const patterns = [...new Set((Array.isArray(r.patterns) ? r.patterns : String(r.patterns || '').split(/\r?\n/)).map((p) => String(p).trim()).filter(Boolean))].slice(0, 8);
    if (patterns.some((p) => p.length > 1024)) throw new Error('Log pattern exceeds 1024 characters');
    const patternMode = r.patternMode === 'regex' ? 'regex' : 'literal';
    if (patternMode === 'regex') for (const p of patterns) { try { new RegExp(p); } catch { throw new Error('Invalid pattern: ' + p); } }
    const existing = this.data.logs.find((l) => l.id === r.id);
    const runId = r.runId ? idOf(r.runId) : existing?.runId;
    if (existing && (existing.serverId !== sid || existing.runId !== runId)) throw new Error('Log binding cannot be changed');
    if (existing?.automatic && path !== existing.path) throw new Error('An automatic log follows the task output');
    if (runId && this.researchRequest) {
      const run = await this.researchRequest('runGet', { id: runId });
      if (run.serverId !== sid) throw new Error('Run belongs to a different server');
      if (this.closed || this.data.logs.find((l) => l.id === r.id) !== existing) throw new Error('Log changed during save');
    }
    const same = existing?.path === path ? existing : undefined;
    const unchanged = same && JSON.stringify(same.patterns) === JSON.stringify(patterns) && (same.patternMode || 'regex') === patternMode;
    return this.upsert('logs', {
      id: r.id, serverId: sid, runId, name: text(r.name || 'log', 120), path, patterns, patternMode,
      automatic: automatic || !!same?.automatic, disabledPatterns: unchanged ? same.disabledPatterns || [] : [],
      pendingPreview: unchanged ? same.pendingPreview : undefined, lastError: unchanged ? same.lastError : undefined,
      lastErrorAt: unchanged ? same.lastErrorAt : undefined, trackLoss: r.trackLoss === true, enabled: r.enabled !== false,
      lastLines: same?.lastLines || [], lastHits: same?.lastHits || [], lossPoints: same?.lossPoints || [],
      progressPoints: same?.progressPoints || [], cursor: same?.cursor,
    });
  }
  async request(request) {
    const r = request || {}; const op = r.operation; const sid = String(r.serverId || '');
    if (this.closed) throw new Error('Workbench is closed');
    if (sid && ['logDelete', 'logSave', 'logPoll'].includes(op) && r.id && this.data.logs.some((log) => log.id === r.id && log.serverId !== sid)) throw new Error('Log belongs to another server');
    if (sid && ['taskStart', 'taskStatus', 'taskStop', 'taskLog', 'taskDelete'].includes(op) && this.task(idOf(r.id)).serverId !== sid) throw new Error('Task belongs to another server');
    if (op === 'eventList') return clone(this.data.events.filter((e) => !sid || e.serverId === sid).map((e) => ({ ...e, deliveryPlan: undefined, title: redact(e.title), body: redact(e.body) })));
    if (op === 'system') return this.observeResources(sid, { maxAgeMs: 2000 });
    if (op === 'process') return this.processDetails(sid, pidOf(r.pid));
    if (op === 'gpuProcesses') return require('./monitoring/gpu-processes.cjs').inspect(this, sid);
    if (op === 'gpuDiagnostics') return this.gpuDiagnostics(sid);
    if (op === 'tmux' || op === 'tmux.list') { const result = await this.exec(sid, "if ! command -v tmux >/dev/null 2>&1; then printf '__UNSUPPORTED__'; elif tmux list-sessions -F '#{session_name}\\t#{session_windows}\\t#{session_attached}' 2>/dev/null; then :; else printf '__EMPTY__'; fi"); return { available: !result.includes('__UNSUPPORTED__'), sessions: result.split(/\r?\n/).filter((l) => l && !l.startsWith('__')).map((line) => { const [name, windows, attached] = line.split('\t'); return { name, windows: +windows, attached: +attached }; }) }; }
    if (op === 'tmux.attach') { const sessions = await this.request({ operation: 'tmux.list', serverId: sid }); if (!sessions.sessions.some((s) => s.name === r.name)) throw new Error('Session no longer exists'); return { command: 'tmux attach-session -t ' + quote(String(r.name)) }; }
    if (typeof op === 'string' && op.startsWith('slurm')) return this.slurm.request(r);
    if (op === 'queueList') return this.queue.list(sid);
    if (op === 'queueChange') return this.queue.change(r);
    if (op === 'queueSnapshot') {
      const fields = ['id', 'serverId', 'name', 'cwd', 'gpu', 'status', 'schedule', 'remoteId', 'sessionName', 'exitCode',
        'startedAt', 'finishedAt', 'stateError', 'runError', 'logError', 'error'];
      const tasks = this.data.tasks.filter((t) => t.serverId === sid).map((task) => ({
        ...Object.fromEntries(fields.map((key) => [key, task[key]])),
        command: task.command.length > 500 ? task.command.slice(0, 500) + '…' : task.command,
        preparing: !!task.pendingLaunch, recoveryError: task.recoveryError,
      }));
      return { ...this.queue.list(sid), tasks: clone(tasks) };
    }
    if (['taskSave', 'taskDelete'].includes(op) && r.id && this.queue.contains(idOf(r.id))) throw new Error('Remove the task from the queue first');
    if (op === 'taskList') return clone(this.data.tasks.filter((t) => !sid || t.serverId === sid));
    if (op === 'taskSave') {
      this.checkServer(sid);
      const existing = r.id ? this.data.tasks.find((t) => t.id === idOf(r.id)) : null;
      if (existing && existing.serverId !== sid) throw new Error('Task server cannot be changed');
      if (existing && (existing.remoteId || existing.pendingLaunch || this.running.has(existing.id))) throw new Error('Started tasks are immutable; create a new task');
      const schema = require('./generated/schema.js');
      const values = schema.taskFormSchema.safeParse({ name: r.name || 'Training', command: r.command, cwd: r.cwd ?? '~', gpu: r.gpu ?? '' });
      if (!values.success) throw new Error('Invalid task ' + String(values.error.issues[0].path[0]));
      if (r.schedule?.enabled !== false && Array.isArray(r.schedule?.days) && !r.schedule.days.length) throw new Error('Select at least one day');
      const schedule = normalizeSchedule(r.schedule, existing?.schedule);
      const training = schema.runInputSchema.parse({ serverId: sid, ...values.data, parameters: r.parameters, totalSteps: r.totalSteps, workspaceId: r.workspaceId });
      return this.upsert('tasks', {
        id: r.id, serverId: sid, ...values.data, schedule, workspaceId: training.workspaceId, parameters: training.parameters,
        totalSteps: training.totalSteps, logPath: text(r.logPath),
        terminal: r.terminal && typeof r.terminal === 'object' ? { name: text(r.terminal.name, 120) } : {},
        status: 'saved', createdAt: existing?.createdAt || Date.now(),
      });
    }
    if (op === 'taskStart') return this.startTask(idOf(r.id));
    if (op === 'taskStop') return this.killTask(idOf(r.id), 'Stopped manually');
    if (op === 'taskStatus') return this.taskStatus(idOf(r.id));
    if (op === 'taskLog') { const task = this.task(idOf(r.id)); if (!task.remoteId) return { text: '', truncated: false }; return { text: await this.exec(task.serverId, 'tail -c 262144 -- ' + taskPath(task.remoteId) + '/output.log'), truncated: true }; }
    if (op === 'taskDelete') { const task = this.task(idOf(r.id)); if (task.pendingLaunch || this.running.has(task.id) || this.stopping.has(task.id) || ['starting', 'running', 'unknown'].includes(task.status)) throw new Error('A live task must remain tracked'); this.commitLists({ tasks: this.data.tasks.filter((t) => t.id !== task.id) }); return true; }
    if (op === 'watchList' || op === 'ruleList' || op === 'templateList') return clone(this.data[op === 'watchList' ? 'watches' : op === 'ruleList' ? 'rules' : 'templates'].filter((t) => !sid || !t.serverId || t.serverId === sid));
    if (['watchSave', 'ruleSave', 'templateSave'].includes(op)) {
      const kind = op === 'watchSave' ? 'watches' : op === 'ruleSave' ? 'rules' : 'templates';
      if (kind !== 'templates' && (kind === 'watches' || sid)) this.checkServer(sid);
      const item = workbenchItem(kind, r, sid);
      const existing = item.id && this.data[kind].find((saved) => saved.id === item.id);
      if (existing && 'serverId' in item && (existing.serverId || '') !== item.serverId) throw new Error('Item belongs to another server');
      return this.upsert(kind, item);
    }
    if (op === 'watchEnabled' || op === 'ruleEnabled') {
      const kind = op === 'watchEnabled' ? 'watches' : 'rules';
      const id = idOf(r.id), existing = this.data[kind].find((item) => item.id === id);
      if (!existing || typeof r.enabled !== 'boolean') throw new Error('Invalid alert item');
      if (existing.serverId && existing.serverId !== sid) throw new Error('Item belongs to another server');
      if (existing.serverId) this.checkServer(existing.serverId);
      if (existing.enabled === r.enabled) return clone(existing);
      return this.upsert(kind, workbenchItem(kind, { ...existing, enabled: r.enabled }, existing.serverId));
    }
    if (op === 'templateRender') { const template = this.data.templates.find((t) => t.id === r.id); if (!template) throw new Error('Template not found'); return { command: template.command.replace(/\{\{([a-zA-Z_]\w*)\}\}/g, (_whole, key) => { if (!Object.hasOwn(r.parameters || {}, key)) throw new Error('Missing parameter: ' + key); return quote(text(r.parameters[key], 4096)); }) }; }
    if (['watchDelete', 'ruleDelete', 'templateDelete'].includes(op)) {
      const kind = op === 'watchDelete' ? 'watches' : op === 'ruleDelete' ? 'rules' : 'templates';
      const id = idOf(r.id), existing = this.data[kind].find((item) => item.id === id);
      if (existing?.serverId && existing.serverId !== sid) throw new Error('Item belongs to another server');
      this.commitLists({ [kind]: this.data[kind].filter((t) => t.id !== id) });
      this.resetProgress(kind, id); return true;
    }
    if (op === 'containers') return this.containers(sid, r.engine);
    if (op === 'containerLogs' || op === 'containerShell') { const engine = r.engine === 'podman' ? 'podman' : 'docker'; const id = String(r.containerId || ''); if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('Invalid container ID'); if (op === 'containerShell') return { command: engine + ' exec -it ' + quote(id) + ' /bin/sh' }; return { text: await this.exec(sid, engine + ' logs --tail 300 --timestamps ' + quote(id) + ' 2>&1') }; }
    if (op === 'serviceTemplate') { const name = r.name === 'tensorboard' ? 'tensorboard' : r.name === 'web' ? 'web' : 'jupyter'; const remotePort = portOf(r.remotePort || (name === 'tensorboard' ? 6006 : 8888)); const localPort = portOf(r.localPort || remotePort); const command = name === 'jupyter' ? `jupyter lab --no-browser --ip=127.0.0.1 --port=${remotePort}` : name === 'tensorboard' ? `tensorboard --logdir=${quote(text(r.logDir || './runs'))} --host=127.0.0.1 --port=${remotePort}` : ''; return { name, serverId: sid, remoteHost: '127.0.0.1', remotePort, localPort, url: `http://127.0.0.1:${localPort}`, command }; }
    if (op === 'report') return this.report(sid, r.rangeMs);
    if (op === 'envCollect') return this.envCollect(sid);
    if (op === 'envList') return clone(this.data.env.filter((row) => !sid || row.serverId === sid));
    if (op === 'usageReport') return this.usageReport(Math.max(1, Math.min(365, finite(r.rangeDays, 30))));
    if (op === 'logList') return clone(this.data.logs.filter((log) => !sid || log.serverId === sid));
    if (op === 'logSave') return this.saveLog(r, sid);
    if (op === 'logDelete') {
      const id = idOf(r.id);
      const owners = this.data.tasks.filter((task) => task.logWatcherId === id);
      const saved = owners.map((task) => [task.logMonitoringDisabled, task.logError]);
      for (const task of owners) { task.logMonitoringDisabled = true; delete task.logError; }
      try { this.commitLists({ logs: this.data.logs.filter((l) => l.id !== id) }); }
      catch (error) { owners.forEach((task, i) => { [task.logMonitoringDisabled, task.logError] = saved[i]; }); throw error; }
      return true;
    }
    if (op === 'logPoll') return this.pollLog(idOf(r.id));
    throw new Error('Unsupported workbench operation');
  }
  task(id) { const task = this.data.tasks.find((t) => t.id === id); if (!task) throw new Error('Task not found'); this.checkServer(task.serverId); return task; }
  async discardRegistration(task) {
    if (this.researchRequest) {
      await this.researchRequest('runAbortUnsent', { id: task.pendingLaunch, serverId: task.serverId, taskId: task.id });
    }
    if (this.closed || !this.data.tasks.includes(task)) return;
    const restored = { ...task };
    delete restored.pendingLaunch;
    delete restored.recoveryError;
    this.commitLists({ tasks: this.data.tasks.map((item) => item === task ? restored : item) });
  }
  async recoverLaunches() {
    for (const task of this.data.tasks) {
      if (this.closed || !task.pendingLaunch || this.running.has(task.id) || !this.data.tasks.includes(task)) continue;
      this.running.add(task.id);
      try { await this.discardRegistration(task); }
      catch (error) { task.recoveryError = String(error.message || error); }
      finally { this.running.delete(task.id); }
    }
  }
  async startTask(id, scheduled = null, queue = null) {
    const prior = this.task(id);
    if (this.queue.contains(id) && (!queue || queue !== this.queue.get(prior.serverId) || queue.ids[0] !== id || queue.paused)) {
      throw new Error('Task is managed by the queue');
    }
    if (prior.pendingLaunch || this.closed || this.stopping.has(id) || this.running.has(id) || this.statusInFlight.has(id)) throw new Error('Task operation in progress');
    if (prior.remoteId && (!scheduled || ['starting', 'running', 'unknown'].includes(prior.status))) throw new Error('Task already started; create a new card to rerun');
    this.running.add(id);
    try {
      const startedAt = scheduled?.now ?? Date.now();
      const schedule = prior.schedule && { ...prior.schedule };
      if (schedule?.enabled) {
        const clock = scheduled?.clock || await this.serverClock(prior.serverId, startedAt);
        const window = windowState(schedule, clock.date, clock.minutes);
        if (scheduled && (!window.inside || schedule.lastOccurrence === window.occurrenceKey)) throw new Error('Schedule window changed');
        if (window.inside) { schedule.lastOccurrence = window.occurrenceKey; schedule.lastStartAt = startedAt; }
      }
      if (this.closed || this.task(id) !== prior || scheduled && scheduled.task !== prior) throw new Error('Task changed during launch');
      // Only copy the task definition. Every occurrence gets new run, log and event identities.
      const fields = ['id', 'name', 'serverId', 'workspaceId', 'command', 'cwd', 'gpu', 'parameters', 'totalSteps', 'logPath', 'terminal', 'createdAt'];
      const definition = Object.fromEntries(fields.map((key) => [key, prior[key]]));
      const task = { ...definition, schedule, remoteId: crypto.randomUUID(), status: 'starting', startedAt };
      // Until the second commit the old card is intact, and no command can
      // have reached SSH. An interrupted registration is therefore recoverable.
      const staging = { ...prior, pendingLaunch: task.remoteId };
      this.commitLists({ tasks: this.data.tasks.map((item) => item === prior ? staging : item) });
      let registered = false;
      try {
        await this.ensureTaskRun(task, 'starting');
        registered = !!this.researchRequest;
        if (this.closed || this.task(id) !== staging || queue && this.queue.get(prior.serverId) !== queue) throw new Error('Task changed before launch');
        this.commitLists({ tasks: this.data.tasks.map((item) => item === staging ? task : item) });
      } catch (error) {
        if (!this.closed && this.data.tasks.includes(staging)) {
          if (registered) await this.discardRegistration(staging);
          else this.commitLists({ tasks: this.data.tasks.map((item) => item === staging ? prior : item) });
        }
        throw error;
      }
      return await this.launchTask(task);
    } finally { this.running.delete(id); }
  }
  async launchTask(task) {
    const dir = taskPath(task.remoteId), cwd = task.cwd === '~' ? '"$HOME"' : quote(task.cwd);
    const script = [
      '#!/bin/sh', 'SC_TASK_DIR=' + dir,
      'printf "%s\\n" "$$" >"$SC_TASK_DIR/runner.pid"',
      'sed \'s/^.*) //\' /proc/$$/stat | awk \'{print $20}\' >"$SC_TASK_DIR/runner.start"',
      "trap 'rc=$?; trap - EXIT; printf \"%s\\n\" \"$rc\" >\"$SC_TASK_DIR/exit.tmp\"; mv \"$SC_TASK_DIR/exit.tmp\" \"$SC_TASK_DIR/exit.code\"; exit \"$rc\"' EXIT",
      'cd -- ' + cwd + ' || exit 125',
      task.gpu ? 'export CUDA_VISIBLE_DEVICES=' + quote(task.gpu) : '',
      'sh -c ' + quote(task.command), 'exit "$?"',
    ].join('\n') + '\n';
    const command = 'umask 077; mkdir -p "$HOME/.local/state/serverconsole/tasks" && mkdir ' + dir +
      ' && printf %s ' + quote(script) + ' >' + dir + '/runner.sh && chmod 700 ' + dir + '/runner.sh || exit 1; ' +
      'if command -v tmux >/dev/null 2>&1; then tmux new-session -d -s ' + quote('sc-' + task.remoteId) + ' ' +
      quote('sh ' + dir + '/runner.sh >' + dir + '/output.log 2>&1') + " || exit 1; printf 'tmux\\n'; " +
      'else nohup sh ' + dir + '/runner.sh >' + dir + "/output.log 2>&1 </dev/null & printf 'nohup\\n'; fi; printf '__SC_HOME__%s\\n' \"$HOME\"; (cd -- " + cwd + " 2>/dev/null && printf '__SC_CWD__%s\\n' \"$(pwd -P)\") || true";
    try {
      const acknowledgement = (await this.exec(task.serverId, command)).trim(), mode = acknowledgement.split(/\r?\n/)[0];
      if (!['tmux', 'nohup'].includes(mode)) throw new Error('Task launcher did not acknowledge startup');
      task.mode = mode; task.sessionName = mode === 'tmux' ? 'sc-' + task.remoteId : null; task.status = 'starting';
      task.ownedLog = '~/.local/state/serverconsole/tasks/' + task.remoteId + '/output.log';
      const suppliedHome = acknowledgement.split(/\r?\n/).find((line) => line.startsWith('__SC_HOME__'))?.slice(11);
      if (suppliedHome?.startsWith('/')) task.remoteHome = suppliedHome;
      const physicalCwd = acknowledgement.split(/\r?\n/).find((line) => line.startsWith('__SC_CWD__'))?.slice(10);
      if (physicalCwd?.startsWith('/')) task.physicalCwd = physicalCwd;
      await this.ensureTaskLog(task); await this.syncTaskRun(task);
      this.persist(); return clone(task);
    } catch (error) { task.status = 'unknown'; task.error = String(error); if (this.researchRequest) await this.researchRequest('runUpdate', { id: task.remoteId, status: 'unknown' }).catch(() => {}); this.persist(); throw error; }
  }
  taskStatus(id) {
    const task = this.task(id);
    if (task.pendingLaunch || !task.remoteId || this.running.has(id) || this.stopping.has(id)) return Promise.resolve(clone(task));
    const active = this.statusInFlight.get(id);
    if (active?.task === task && active.remoteId === task.remoteId) return active.request;
    const probe = { task, remoteId: task.remoteId };
    const current = () => !this.closed && this.data.tasks.includes(task) && task.remoteId === probe.remoteId &&
      this.statusInFlight.get(id) === probe && !this.stopping.has(id);
    this.statusInFlight.set(id, probe);
    probe.request = this.observeTask(task, current).finally(() => {
      if (this.statusInFlight.get(id) === probe) this.statusInFlight.delete(id);
    });
    return probe.request;
  }
  async observeTask(task, current) {
    const result = () => clone(this.data.tasks.find((item) => item.id === task.id) || task);
    if (this.researchRequest) {
      try {
        const saved = await this.ensureTaskRun(task);
        if (!current()) return result();
        if (saved && ['succeeded', 'failed', 'stopped'].includes(saved.status)) {
          if (!['succeeded', 'failed', 'stopped'].includes(task.status) && saved.status !== 'stopped') task.completionPending = true;
          task.status = saved.status; task.exitCode = saved.exitCode; task.finishedAt = saved.finishedAt; delete task.error;
        }
      } catch (error) { if (!current()) return result(); if (error.code === 'RUN_DELETED') this.detachDeletedRun(task.remoteId); else task.runError = String(error.message || error); }
    }
    if (task.status === 'stopped' || ['succeeded', 'failed'].includes(task.status) && Number.isInteger(task.exitCode)) return this.finishObservation(task, current, result);
    const dir = taskPath(task.remoteId);
    const command = 'if test -f ' + dir + '/exit.code; then cat ' + dir + '/exit.code; ' +
      'elif test -s ' + dir + '/runner.pid && test -s ' + dir + '/runner.start; then pid=$(cat ' + dir + '/runner.pid); expected=$(cat ' + dir + '/runner.start); ' +
      'case "$pid" in ""|*[!0-9]*) printf __UNKNOWN__;; *) current=$(sed \'s/^.*) //\' /proc/"$pid"/stat 2>/dev/null | awk \'{print $20}\'); ' +
      'if test -n "$current" && test "$current" = "$expected"; then printf __PENDING__; else printf __UNKNOWN__; fi;; esac; ' +
      'else printf __STARTING__; fi';
    let output;
    try { output = (await this.exec(task.serverId, command)).trim(); }
    catch (error) {
      if (!current()) return result();
      task.status = 'unknown'; task.error = String(error.message || error);
      await this.syncTaskRun(task);
      if (current()) this.persist();
      throw error;
    }
    if (!current()) return result();
    delete task.error;
    if (/^\d{1,3}$/.test(output) && Number(output) <= 255) {
      const done = ['succeeded', 'failed'].includes(task.status);
      task.exitCode = +output; task.status = task.exitCode === 0 ? 'succeeded' : 'failed';
      if (!done) { task.finishedAt = Date.now(); task.completionPending = true; }
    } else task.status = output === '__PENDING__' ? 'running' : output === '__STARTING__' && Date.now() - task.startedAt < 30000 ? 'starting' : 'unknown';
    return this.finishObservation(task, current, result);
  }
  async finishObservation(task, current, result) {
    await this.ensureTaskLog(task);
    if (!current()) return result();
    await this.syncTaskRun(task);
    if (current()) this.commitTaskObservation(task);
    return result();
  }

  async ensureTaskRun(task, status = 'unknown') {
    if (!this.researchRequest || !task.remoteId || task.runDeleted) return;
    return this.researchRequest('runCreate', { id: task.remoteId, taskId: task.id, workspaceId: task.workspaceId || null, serverId: task.serverId, name: task.name, command: task.command, cwd: task.cwd, gpu: task.gpu || '', parameters: task.parameters || {}, totalSteps: task.totalSteps || null, status, startedAt: task.startedAt });
  }
  async syncTaskRun(task) {
    if (!this.researchRequest || !task.remoteId || task.runDeleted) return;
    try { await this.ensureTaskRun(task); await this.researchRequest('runUpdate', { id: task.remoteId, status: task.status, exitCode: task.exitCode ?? null, finishedAt: task.finishedAt ?? null, error: task.error || task.logError || null }); delete task.runError; }
    catch (error) { if (error.code === 'RUN_DELETED') this.detachDeletedRun(task.remoteId); else task.runError = String(error.message || error); }
  }
  async ensureTaskLog(task) {
    if (!this.researchRequest || !task.remoteId || task.runDeleted || task.logMonitoringDisabled) return;
    const key = 'log-binding:' + task.id; if (this.running.has(key)) return;
    const existing = this.data.logs.find((log) => log.runId === task.remoteId && (log.automatic || log.id === task.logWatcherId));
    this.running.add(key);
    try {
      if (existing) {
        if (existing.automatic === undefined && existing.path.endsWith('/.local/state/serverconsole/tasks/' + task.remoteId + '/output.log')) existing.automatic = true;
        task.logWatcherId = existing.id; delete task.logError; return;
      }
      const home = task.remoteHome || await (await this.server(task.serverId)).homePath();
      // A per-run output file gives unambiguous ownership across repeated launches.
      if (this.closed || !this.data.tasks.includes(task) || task.runDeleted || task.logMonitoringDisabled) return;
      const log = await this.saveLog({ runId: task.remoteId, name: task.name, path: home.replace(/\/$/, '') + '/.local/state/serverconsole/tasks/' + task.remoteId + '/output.log', patterns: [], patternMode: 'literal', trackLoss: true }, task.serverId, true);
      task.logWatcherId = log.id; delete task.logError;
    } catch (error) { task.logError = String(error.message || error); }
    finally { this.running.delete(key); }
  }
  detachDeletedRun(runId) {
    for (const task of this.data.tasks) if (task.remoteId === runId) { task.runDeleted = true; task.logMonitoringDisabled = true; delete task.runError; delete task.logError; }
    for (const log of this.data.logs) if (log.runId === runId) { log.enabled = false; delete log.runId; }
  }
  async deleteRun(runId) {
    const run = await this.researchRequest('runGet', { id: runId });
    if (['starting', 'running', 'unknown'].includes(run.status)) throw new Error('Reconcile a live run before deleting it');
    await this.researchRequest('runDelete', { id: runId }); this.detachDeletedRun(runId);
    try { this.persist(); return { deleted: true, trackingCleanupPending: false }; }
    catch { return { deleted: true, trackingCleanupPending: true }; }
  }
  commitTaskObservation(task) {
    const previousEvents = this.data.events, pending = task.completionPending;
    const item = pending ? { id: task.completionEventId || crypto.randomUUID(), type: 'task-finished', deliveryPlan: this.deliveryPlan('task-finished'), serverId: task.serverId, title: redact(task.name), body: 'Exit code: ' + task.exitCode, at: task.finishedAt, taskId: task.id } : null;
    if (item) { task.completionEventId = item.id; task.completionPending = false; this.data.events = [item, ...previousEvents.filter((event) => event.id !== item.id)].slice(0, 1000); }
    delete task.stateError;
    try { this.persist(); }
    catch (error) { this.data.events = previousEvents; if (pending) task.completionPending = true; task.stateError = String(error.message || error); throw error; }
    if (item) {
      try { this.onEvent(item); } catch (error) { task.notificationError = String(error); }
      void Promise.resolve().then(() => this.notify(item.title, item.body)).catch((error) => { task.notificationError = String(error); });
    }
  }

  // Snapshot descendants, validate each process identity, then terminate children before the runner.
  async killTask(id, reason = 'Stopped') {
    if (this.running.has(id) || this.stopping.has(id) || this.closed) throw new Error('Task operation in progress');
    this.stopping.add(id);
    this.statusInFlight.delete(id);
    try { return await this.stopTask(this.task(id), reason); }
    finally { this.stopping.delete(id); }
  }
  async stopTask(task, reason) {
    const remoteId = task.remoteId;
    const current = () => !this.closed && this.data.tasks.includes(task) && task.remoteId === remoteId;
    if (!task.remoteId || !['starting', 'running', 'unknown'].includes(task.status)) throw new Error('Task is not running');
    const dir = taskPath(task.remoteId);
    const command = [
      'sc_dir=' + dir,
      'sc_start() { sed \'s/^.*) //\' /proc/"$1"/stat 2>/dev/null | awk \'{print $20}\'; }',
      'pid=$(cat "$sc_dir/runner.pid") && expected=$(cat "$sc_dir/runner.start") || exit 125',
      'case "$pid:$expected" in *[!0-9:]*|:*|*:) printf "Invalid task identity" >&2; exit 125;; esac',
      'test "$pid" -gt 1 && test "$(sc_start "$pid")" = "$expected" || { printf "Task identity changed or process exited" >&2; exit 125; }',
      'targets=$(ps -eo pid=,ppid= | awk -v root="$pid" \'{p[$1]=$2} END {for (id in p) {n=id; for(i=0;i<1024 && n in p;i++){if(p[n]==root){print id;break} n=p[n]}}}\')',
      'identities=""; for child in $targets "$pid"; do if test "$child" = "$pid"; then stamp="$expected"; else stamp=$(sc_start "$child"); fi; case "$stamp" in ""|*[!0-9]*) continue;; esac; identities="$identities $child:$stamp"; done',
      'for item in $identities; do child=${item%:*}; stamp=${item#*:}; if test "$(sc_start "$child")" = "$stamp"; then kill -TERM "$child" 2>/dev/null || { test -z "$(sc_start "$child")" || exit 126; }; fi; done',
      'sleep 1',
      'for item in $identities; do child=${item%:*}; stamp=${item#*:}; if test "$(sc_start "$child")" = "$stamp"; then kill -KILL "$child" 2>/dev/null || { test -z "$(sc_start "$child")" || exit 126; }; fi; done',
      'sleep 1',
      'for item in $identities; do child=${item%:*}; stamp=${item#*:}; if test "$(sc_start "$child")" = "$stamp" && test "$(sed \'s/^.*) //\' /proc/"$child"/stat | cut -d \' \' -f1)" != Z; then printf "Task process is still running" >&2; exit 126; fi; done',
      'printf __STOPPED__',
    ].join('; ');
    try { const result = (await this.exec(task.serverId, command, 15000)).trim(); if (result !== '__STOPPED__') throw new Error('Task stop was not acknowledged'); }
    catch (error) { if (current()) { task.status = 'unknown'; task.error = String(error); await this.syncTaskRun(task); this.persist(); } throw error; }
    if (!current()) throw new Error('Task changed while stopping');
    delete task.error;
    task.status = 'stopped'; task.finishedAt = Date.now(); await this.syncTaskRun(task); this.persist();
    if (!current()) return clone(task);
    this.event('task-stopped', task.serverId, task.name + ' · ' + reason, '', { taskId: task.id });
    return clone(task);
  }

  // 服务器本地时钟（10s 缓存）。按服务器时间计算窗口是用户确认的语义。
  async serverClock(serverId, now = Date.now()) {
    const cached = this.clockCache.get(serverId);
    if (cached && now - cached.at < 10000) return cached;
    const clock = { at: now, ...parseClock(await this.exec(serverId, "date '+%F %H:%M'", 10000)) };
    this.clockCache.set(serverId, clock);
    return clock;
  }

  // 定时计划 tick（主进程每 15s 调一次）：
  // 窗口内且本窗口未触发过 → 重置并启动；窗口外且仍在跑 → 强制终止。服务器不可达 → 本轮跳过。
  async tickSchedules(now = Date.now()) {
    if (this.closed) return;
    const scheduled = this.data.tasks.filter((t) => t.schedule && t.schedule.enabled !== false && t.serverId);
    if (!scheduled.length) return;
    const byServer = new Map();
    for (const task of scheduled) {
      if (!byServer.has(task.serverId)) byServer.set(task.serverId, []);
      byServer.get(task.serverId).push(task);
    }
    for (const [serverId, tasks] of byServer) {
      let clock;
      try { clock = await this.serverClock(serverId, now); } catch { continue; }
      for (const task of tasks) {
        const lock = 'sched:' + task.id;
        if (task.pendingLaunch || this.closed || !this.data.tasks.includes(task) || !task.schedule?.enabled || this.running.has(lock) || this.running.has(task.id) || this.stopping.has(task.id)) continue;
        this.running.add(lock);
        try { await this.applySchedule(task, clock, now); } catch { /* 下轮重试 */ }
        finally { this.running.delete(lock); }
      }
    }
  }

  async applySchedule(task, clock, now) {
    const schedule = task.schedule;
    const { inside, occurrenceKey } = windowState(schedule, clock.date, clock.minutes);
    const live = !!task.remoteId && ['starting', 'running', 'unknown'].includes(task.status);
    if (!inside) {
      if (live) await this.killTask(task.id, 'Window ended (' + schedule.start + '–' + schedule.end + ')');
      return;
    }
    if (schedule.lastOccurrence === occurrenceKey) return; // 本窗口已处理
    if (live) { // 用户在窗口内手动启动了：占用本窗口，避免双跑；到点终止依然生效
      task.schedule = { ...schedule, lastOccurrence: occurrenceKey, lastStartAt: now };
      try { this.persist(); } catch (error) { task.schedule = schedule; throw error; }
      return;
    }
    if (this.statusInFlight.has(task.id) || this.running.has(task.id) || this.stopping.has(task.id)) return;
    try { await this.startTask(task.id, { task, clock, now }); }
    catch (error) {
      if (!this.closed) this.event('schedule-error', task.serverId, task.name, 'Scheduled start failed: ' + String(error), { taskId: task.id });
      return;
    }
    this.event('schedule-start', task.serverId, task.name, 'Window ' + schedule.start + '–' + schedule.end + ' started', { taskId: task.id });
  }

  async processDetails(sid, pid) {
    const command = `printf '__SC_STAT__\\n'; cat /proc/${pid}/stat || exit 1; printf '\\n__SC_CWD__\\n'; readlink /proc/${pid}/cwd 2>/dev/null || true; printf '__SC_CMD__\\n'; tr '\\000' ' ' </proc/${pid}/cmdline 2>/dev/null; printf '\\n__SC_TREE__\\n'; LC_ALL=C ps -eo pid,ppid,user,etime,args --no-headers; printf '__SC_CGROUP__\\n'; cat /proc/${pid}/cgroup 2>/dev/null || true`;
    const output = await this.exec(sid, command); const split = (start, end) => output.split(start + '\n')[1]?.split(end + '\n')[0]?.trim() || ''; const stat = split('__SC_STAT__', '__SC_CWD__'); const close = stat.lastIndexOf(')'); const fields = stat.slice(close + 2).split(/\s+/); const all = split('__SC_TREE__', '__SC_CGROUP__').split('\n').flatMap((line) => { const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/); return m ? [{ pid: +m[1], ppid: +m[2], user: m[3], elapsed: m[4], command: m[5] }] : []; });
    const selected = new Set([pid]); for (let i = 0; i < all.length; i++) { let changed = false; for (const p of all) if (selected.has(p.ppid) && !selected.has(p.pid)) { selected.add(p.pid); changed = true; } if (!changed) break; }
    const ppid = +fields[1]; return { pid, ppid, startTicks: fields[19] || null, cwd: split('__SC_CWD__', '__SC_CMD__'), command: split('__SC_CMD__', '__SC_TREE__'), cgroup: output.split('__SC_CGROUP__\n')[1]?.trim() || '', tree: all.filter((p) => selected.has(p.pid) || p.pid === ppid), gpus: (this.snapshots.get(sid)?.gpus || []).filter((g) => (g.procs || []).some((p) => p.pid === pid)).map((g) => ({ index: g.index, uuid: g.uuid, name: g.name })) };
  }
  async containers(sid, requested) {
    const engine = requested === 'podman' ? 'podman' : requested === 'docker' ? 'docker' : (await this.exec(sid, 'if command -v docker >/dev/null 2>&1; then printf docker; elif command -v podman >/dev/null 2>&1; then printf podman; else printf unavailable; fi')).trim();
    if (engine === 'unavailable') return { available: false, containers: [], engine: null };
    const command = engine === 'docker' ? "docker ps -a --no-trunc --format '{{json .}}'" : 'podman ps -a --no-trunc --format json'; const output = await this.exec(sid, command); const values = engine === 'podman' ? JSON.parse(output || '[]') : output.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); let stats = [], statsError = null;
    try { const raw = await this.exec(sid, engine === 'docker' ? "docker stats --no-stream --format '{{json .}}'" : 'podman stats --no-stream --format json', 20000); stats = engine === 'docker' ? raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(raw || '[]'); } catch (error) { statsError = String(error); }
    return { available: true, engine, containers: values.map((c) => ({ id: c.ID || c.Id || c.id, name: c.Names || c.names || c.Name, image: c.Image || c.image, status: c.Status || c.status || c.State, ports: c.Ports || c.ports, raw: c })), stats, statsError };
  }
  async report(sid, rangeMs = 604800000) {
    this.checkServer(sid); if (!this.historyQuery) throw new Error('History is unavailable'); const range = [1800000, 3600000, 43200000, 86400000, 604800000].includes(rangeMs) ? rangeMs : 604800000; const base = await this.historyQuery({ serverId: sid, device: 'all', metric: 'util', rangeMs: range });
    const devices = base.devices.filter((d) => d.metric === 'util').slice(0, 64); const results = await Promise.all(devices.map((d) => this.historyQuery({ serverId: sid, device: d.device, metric: d.metric, rangeMs: range })));
    return { serverId: sid, start: base.start, end: base.end, generatedAt: Date.now(), devices: results.map((result, i) => { let integral = 0, coveredMs = 0, peak = null; for (const p of result.points) { if (typeof p.value === 'number' && p.coveredMs > 0) { integral += p.value * p.coveredMs; coveredMs += p.coveredMs; } if (typeof p.max === 'number') peak = peak === null ? p.max : Math.max(peak, p.max); } return { ...devices[i], average: coveredMs ? integral / coveredMs : null, peak, coveredMs, coveragePercent: Math.min(100, coveredMs / (result.end - result.start) * 100), busyEquivalentHours: integral / 100 / 3600000 }; }), tasks: this.data.tasks.filter((t) => t.serverId === sid && t.startedAt >= base.start).map((t) => ({ name: t.name, status: t.status, exitCode: t.exitCode ?? null, startedAt: t.startedAt, finishedAt: t.finishedAt || null })), note: 'Busy-equivalent hours integrate utilization over observed time; uncovered time and untracked jobs are unknown.' };
  }

  // ===== 日志监控：tail + 正则命中 + loss 跟踪 =====
  // 后缀比对：取与 lastLines 的最长公共后缀之后的行为"新增行"，避免文件轮转时误报全量
  static newLines(prev, next) {
    if (!prev || !prev.length || !next.length) return []; // 首次 poll 建基线，不算新增
    const last = prev[prev.length - 1];
    // 追加型日志：在 next 中定位 prev 尾块（自左向右取首个对齐点，重复行偏向多报），右侧即新增
    for (let j = prev.length - 1; j < next.length; j += 1) {
      if (next[j] !== last) continue;
      let aligned = true;
      for (let i = 1; i < prev.length; i += 1) if (prev[prev.length - 1 - i] !== next[j - i]) { aligned = false; break; }
      if (aligned) return next.slice(j + 1);
    }
    return next.slice(); // 无对齐（轮转/清空/超窗）：全量视为新增
  }

  pollLog(id) {
    const source = this.data.logs.find((log) => log.id === id);
    if (this.logInFlight.has(id) && this.logInFlight.get(id).source === source) return this.logInFlight.get(id).promise;
    const request = this.readLog(id).finally(() => { if (this.logInFlight.get(id)?.promise === request) this.logInFlight.delete(id); });
    this.logInFlight.set(id, { promise: request, source }); return request;
  }

  async readLog(id) {
    const original = (this.data.logs || []).find((l) => l.id === id);
    if (!original) throw new Error('Log watcher not found');
    const log = clone(original);
    if (log.automatic && log.completedAt) return log;
    this.checkServer(log.serverId);
    const cursor = log.cursor?.path === log.path ? log.cursor : null;
    const previousOffset = Number.isSafeInteger(cursor?.offset) ? cursor.offset : 0;
    const command = [
      'exec 3<' + quote(log.path) + ' || exit 1',
      "meta=$(stat -Lc '%d:%i:%s' /proc/$$/fd/3) || exit 1",
      'size=${meta##*:}; identity=${meta%:*}',
      'start=' + previousOffset,
      cursor ? 'if test "$identity" != ' + quote(cursor.identity) + ' || test "$size" -lt "$start"; then start=0; fi' : log.runId ? 'start=0' : 'start=$((size > 262144 ? size - 262144 : 0))',
      'count=$((size-start)); test "$count" -le 262144 || count=262144',
      'printf "__SC_LOG__ %s %s %s %s\\n" "$identity" "$size" "$start" "$count"',
      'dd bs=65536 skip="$start" count="$count" iflag=skip_bytes,count_bytes status=none <&3 | base64',
    ].join('; ');
    try {
      const output = await this.exec(log.serverId, command, 15000);
      if (!this.data.logs.includes(original) || this.closed) throw new Error('Log watcher changed during collection');
      const header = output.match(/^__SC_LOG__ ([0-9]+:[0-9]+) ([0-9]+) ([0-9]+) ([0-9]+)\r?\n/);
      if (!header) throw new Error('Unsupported incremental log response');
      const identity = header[1], size = +header[2], start = +header[3], expected = +header[4];
      if (![size, start, expected].every(Number.isSafeInteger) || expected > 262144 || start > size) throw new Error('Invalid log cursor');
      const bytes = Buffer.from(output.slice(header[0].length).replace(/\s/g, ''), 'base64');
      if (bytes.length !== expected) throw new Error('Log read incomplete; file may have changed during collection');
      if (bytes.includes(0)) throw new Error('Binary content cannot be parsed as a training log');
      const continuous = cursor && cursor.identity === identity && start === cursor.offset;
      const decoder = new StringDecoder('utf8');
      const input = continuous && cursor.byteRemainder ? Buffer.concat([Buffer.from(cursor.byteRemainder, 'base64'), bytes]) : bytes;
      const decoded = decoder.write(input);
      let tail = input.length - 1;
      while (tail >= Math.max(0, input.length - 4) && (input[tail] & 0xc0) === 0x80) tail--;
      const lead = input[tail], expectedWidth = lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xc2 && lead <= 0xdf ? 2 : 1;
      const remainderBytes = tail >= 0 && input.length - tail < expectedWidth ? input.subarray(tail).toString('base64') : '';
      const content = (continuous ? cursor.partial || '' : '') + decoded;
      const parts = content.split(/\r?\n/), partial = parts.pop() || '';
      const run = log.runId && this.researchRequest ? await this.researchRequest('runGet', { id: log.runId }) : null;
      if (run && run.serverId !== log.serverId) throw new Error('Log belongs to a different server');
      // Only an owned, completed task has a definitive final line. Wait for two identical EOFs.
      const terminal = log.automatic && run && ['failed', 'succeeded', 'stopped'].includes(run.status);
      const atEnd = start + bytes.length === size;
      const complete = terminal && atEnd && continuous && cursor.terminalEof && expected === 0;
      if (complete && partial) parts.push(partial);
      const fresh = cursor || log.runId ? parts : [];
      log.lastLines = [...(continuous ? log.lastLines || [] : []), ...parts].slice(-60).map((line) => line.slice(0, 65536));
      log.cursor = { path: log.path, identity, offset: start + bytes.length, partial: complete ? '' : partial.slice(-65536),
        byteRemainder: complete ? '' : remainderBytes, terminalEof: Boolean(terminal && atEnd) };
      log.backlogBytes = Math.max(0, size - log.cursor.offset); log.lastPollAt = Date.now();
      let trainingContext = null;
      if (run) {
        trainingContext = { raw: content, identity, base: start - (continuous ? Buffer.byteLength(cursor.partial || '', 'utf8') + Buffer.from(cursor.byteRemainder || '', 'base64').length : 0), source: 'log:' + crypto.createHash('sha256').update(log.path).digest('hex').slice(0, 24) };
      }
      const parsed = await parseLogInWorker(fresh, (log.patterns || []).filter((pattern) => !(log.disabledPatterns || []).includes(pattern)), log.patternMode || 'regex', log.trackLoss || Boolean(log.runId), trainingContext, trainingContext ? async (batch) => {
        if (this.closed || !this.data.logs.includes(original)) throw new Error('Log watcher changed during training commit');
        await this.researchRequest('runAppend', { runId: log.runId, points: batch.points, events: batch.events });
      } : null);
      if (this.closed || !this.data.logs.includes(original)) throw new Error('Log watcher changed during parsing');
      if (parsed.timedOut) {
        log.enabled = false; log.lastError = 'Log matching timed out; watcher paused'; log.lastErrorAt = Date.now();
        log.cursor = cursor; log.backlogBytes = Math.max(0, size - (cursor?.offset || 0));
        log.pendingPreview = parts.slice(-60).map((line) => line.slice(0, 65536));
        log.lastLines = original.lastLines || [];
      } else if (parsed.disabledPatterns.length) {
        log.disabledPatterns = [...new Set([...(log.disabledPatterns || []), ...parsed.disabledPatterns])];
        log.lastError = 'Timed-out patterns disabled; affected lines require review: ' + parsed.disabledPatterns.join(', ').slice(0, 400);
        log.lastErrorAt = Date.now(); log.pendingPreview = parts.slice(-60).map((line) => line.slice(0, 65536));
      } else if (!(log.disabledPatterns || []).length) { delete log.pendingPreview; delete log.lastError; }
      if (complete && !parsed.timedOut) {
        log.completedAt = log.lastPollAt;
        log.enabled = false;
        if (remainderBytes) { log.lastError = 'Incomplete UTF-8 sequence at the end of the log'; log.lastErrorAt = log.lastPollAt; }
      }
      const hits = parsed.hits;
      if (hits.length) {
        log.lastHits = [...(log.lastHits || []), ...hits.map((line) => ({ line: line.slice(0, 500), at: Date.now() }))].slice(-20);
      }
      if (log.trackLoss) for (const { loss, step, epoch } of parsed.progress) {
        if (loss !== null) log.lossPoints = [...(log.lossPoints || []), loss].slice(-120);
        if (loss !== null || step !== null || epoch !== null) log.progressPoints = [...(log.progressPoints || []), { at: Date.now(), loss, step, epoch }].slice(-120);
      }
      const item = hits.length ? { id: crypto.randomUUID(), type: 'log-hit', deliveryPlan: this.deliveryPlan('log-hit'), serverId: log.serverId, title: redact(log.name) + ' · pattern matched', body: redact(hits.slice(0, 3).join(' | ')).slice(0, 400), at: Date.now(), logId: log.id } : null;

      const previousLogs = this.data.logs, previousEvents = this.data.events;
      this.data.logs = previousLogs.map((entry) => entry === original ? log : entry);
      if (item) this.data.events = [item, ...previousEvents].slice(0, 1000);
      try { this.persist(); }
      catch (error) { this.data.logs = previousLogs; this.data.events = previousEvents; throw error; }
      // Publish only after the cursor and its event are committed together.
      // Delivery failures cannot roll back a cursor that is already on disk.
      if (item) {
        try { this.onEvent(item); } catch (error) { log.lastNotificationError = String(error); }
        void Promise.resolve().then(() => this.notify(item.title, item.body)).catch((error) => {
          log.lastNotificationError = String(error);
          try { this.onEvent({ type: 'notification-error', error: String(error), at: Date.now() }); } catch { /* The persisted log-hit remains available in the event list. */ }
        });
      }
      return clone(log);
    } catch (error) {
      if (error.code === 'RUN_DELETED') { this.detachDeletedRun(log.runId); try { this.persist(); } catch { /* The database tombstone remains authoritative. */ } return clone(original); }
      if (this.data.logs.includes(original)) {
        original.lastError = String(error); original.lastErrorAt = Date.now();
        try { this.persist(); } catch { /* Keep the old cursor and the visible in-memory error for retry. */ }
      }
      throw error;
    }
  }

  async tickLogs() {
    if (this.closed || this.logTicking) return;
    this.logTicking = true;
    try { for (const log of (this.data.logs || []).filter((l) => l.enabled !== false)) {
      if (this.closed) break;
      const lock = 'log:' + log.id;
      if (this.running.has(lock)) continue;
      this.running.add(lock);
      try { await this.pollLog(log.id); } catch { /* pollLog persists the error for the next UI refresh. */ }
      finally { this.running.delete(lock); }
    } } finally { this.logTicking = false; }
  }

  // ===== 环境一致性 =====
  async envCollect(sid) {
    this.checkServer(sid);
    const out = await this.exec(sid, [
      "printf '__SC_DRV__\\n'; nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -1",
      "printf '__SC_CUDA__\\n'; nvcc --version 2>/dev/null | grep -o 'release [0-9.]*' | head -1",
      "printf '__SC_OS__\\n'; uname -r; . /etc/os-release 2>/dev/null && printf '%s\\n' \"$PRETTY_NAME\"",
      "printf '__SC_PY__\\n'; python3 --version 2>&1 | head -1",
      "printf '__SC_TORCH__\\n'; python3 -c 'import torch; print(torch.__version__, torch.version.cuda)' 2>/dev/null || printf 'not-installed\\n'",
      'true',
    ].join('; '), 30000);
    const pick = (tag) => { const seg = out.split(tag + '\n')[1] || ''; return seg.split(/__SC_[A-Z]+__\n/)[0].split('\n').map((l) => l.trim()).filter(Boolean); };
    const entry = { id: sid, serverId: sid, at: Date.now(),
      driver: pick('__SC_DRV__')[0] || '', cuda: (pick('__SC_CUDA__')[0] || '').replace('release ', ''),
      kernel: pick('__SC_OS__')[0] || '', os: pick('__SC_OS__').slice(1).join(' ') || '',
      python: (pick('__SC_PY__')[0] || '').replace('Python ', ''), torch: pick('__SC_TORCH__')[0] || '' };
    this.data.env = [...(this.data.env || []).filter((e) => e.serverId !== sid), entry];
    this.persist();
    return clone(entry);
  }

  async gpuDiagnostics(sid) {
    this.checkServer(sid);
    const fields = ['pstate', 'ecc.mode.current', 'ecc.errors.uncorrected.volatile.total', 'pcie.link.gen.current', 'pcie.link.width.current', 'mig.mode.current', 'clocks_throttle_reasons.active', 'clocks.current.sm', 'clocks.max.sm'];
    const command = fields.map((field, index) => `printf '__SC_DIAG_${index}__\\n'; nvidia-smi --query-gpu=index,uuid,${field} --format=csv,noheader,nounits 2>/dev/null || printf '__UNSUPPORTED__\\n'`).join('; ') + "; printf '__SC_DIAG_LAYOUT__\\n'; nvidia-smi -L 2>/dev/null || true; printf '__SC_DIAG_NVLINK__\\n'; nvidia-smi nvlink --status 2>/dev/null || true";
    const output = await this.exec(sid, command, 30000), devices = new Map();
    for (const [index, field] of fields.entries()) {
      const block = (output.split(`__SC_DIAG_${index}__\n`)[1] || '').split(/__SC_DIAG_/)[0];
      for (const line of block.split(/\r?\n/)) {
        const [gpuIndex, uuid, ...rest] = line.split(',').map((value) => value.trim());
        if (!/^\d+$/.test(gpuIndex) || !uuid || !rest.length) continue;
        if (!devices.has(uuid)) devices.set(uuid, { index: Number(gpuIndex), uuid, metrics: {} });
        const value = rest.join(',').trim(), supported = value !== '' && !/n\/a|not.supported|unsupported/i.test(value);
        devices.get(uuid).metrics[field] = { value: supported ? value : null, supported };
      }
    }
    for (const device of devices.values()) for (const field of fields) device.metrics[field] ||= { value: null, supported: false };
    return { at: Date.now(), available: devices.size > 0, devices: [...devices.values()], layout: (output.split('__SC_DIAG_LAYOUT__\n')[1] || '').split('__SC_DIAG_NVLINK__')[0].trim().slice(0, 65536), nvlink: (output.split('__SC_DIAG_NVLINK__\n')[1] || '').trim().slice(0, 65536) };
  }

  // ===== 按用户 GPU·时长统计（来自历史聚合器的 usage_minutes） =====
  usageReport(rangeDays = 30) {
    if (!this.usageQuery) throw new Error('Usage accounting is unavailable');
    return this.usageQuery(Math.max(1, Math.min(365, rangeDays)));
  }
}



module.exports = { WorkbenchManager, parseSystem, quote, SYSTEM_COMMAND, windowState, parseClock, normalizeSchedule };
