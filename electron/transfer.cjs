const lang = require('./lang.cjs');
const { StateFile, validTransfers } = require('./state-file.cjs');
const { DirectResources, keyCommand } = require('./direct-resources.cjs');
// 传输引擎：多任务队列 + 任务级并发 + 进度/速度 + 暂停/取消 + 断点续传
// 支持：upload（本地→远程）、download（远程→本地，先写 .scpart 完成后改名）、
//      relay（服务器 A→服务器 B，本机内存流中继、不落盘）
// Sequential streams resume only from verified task-owned staging files.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { TransferStaging } = require('./transfer-staging.cjs');
const { transferEntries } = require('./transfer-paths.cjs');
const { serializeTask, canResume, migrateTask } = require('./task-store.cjs');
const { verifiedOffset, verifiedRemoteOffset, remoteStat, uploadPart, commitUpload, commitIfMissing, remoteExists, assertActive } = require('./safe-files.cjs');

const DEFAULT_CONCURRENCY = 15; // 同时传输的顶层任务数（默认，可在设置中 1-15 调整）
const MAX_CONCURRENT_TASKS = DEFAULT_CONCURRENCY;
const RECENT_KEEP = 120; // 每个任务保留的最近传输文件名条数（环形，避免广播/内存膨胀）
const RELAY_FILE_CONCURRENCY = 6; // Bounded concurrency within one directory task; tune from measured workloads.
const DIR_LIST_TIMEOUT = 30000; // 列举单个远程目录的超时，避免异常目录无限挂起
const STREAM_CHUNK = 128 * 1024; // 单流读块大小
const PART_SUFFIX = '.scpart';
const EMIT_MS = 250;
const KEEP_FINISHED = 200; // 已结束/暂停任务最多保留条数，超出按时间淘汰，防止任务无限累积撑爆内存与持久化文件
const SAVE_DEBOUNCE = 1000; // 持久化防抖（毫秒）

/** @type {Error & { aborted?: boolean }} */
const ABORT = new Error('__ABORT__');
ABORT.aborted = true;

const posixJoin = (dir, name) => (!dir || dir === '.' ? name : dir.replace(/\/$/, '') + '/' + name);

// 任务级门控：登记在传流与中止回调，取消/暂停时一次性中断所有在传流，结束即注销（不残留引用）
function makeGate() {
  return {
    canceled: false,
    _streams: new Set(),
    _abortFns: new Set(),
    track(s) {
      if (s) this._streams.add(s);
    },
    untrack(s) {
      if (s) this._streams.delete(s);
    },
    onAbort(fn) {
      this._abortFns.add(fn);
      return () => this._abortFns.delete(fn);
    },
    abort() {
      this.canceled = true;
      for (const fn of this._abortFns) {
        try {
          fn();
        } catch {
          /* noop */
        }
      }
      for (const s of this._streams) {
        try {
          s.destroy();
        } catch {
          /* noop */
        }
      }
    },
  };
}

// 给 SFTP 操作加超时，防止异常目录/网络抖动让任务无限 pending
function withTimeout(p, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(lang.t('operationTimeout', { seconds: Math.round(ms / 1000), detail: label || 'SFTP' }))), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function humanErr(e) {
  const m = String((e && e.message) || e || lang.t('transferFailed', { detail: '—' }));
  return m === '__ABORT__' ? lang.t('aborted') : m;
}

// 把可读流泵到可写流，带背压、字节计数、可中止、可选全局限速
// ssh2's automatic _final destroys the handle before the Writable can emit
// finish on recent Node versions. Close the SFTP handle explicitly after all
// writes were acknowledged, then wait for its close event before committing.
function remoteWriter(sftp, file, offset) {
  const stream = sftp.createWriteStream(file, {
    start: offset, flags: offset ? 'a' : 'w', chunkSize: STREAM_CHUNK, autoClose: false,
  });
  stream.once('finish', () => stream.destroy());
  return stream;
}

// limitTake: 管理器级共享令牌桶回调，入参字节数，返回需要暂停的毫秒数（0=不限）
function pump(rs, ws, onBytes, gate, limitTake) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    let backpressured = false, ended = false, finished = false;
    let limitTimer = null;
    let offLimit = () => {};
    const maybeResume = () => {
      if (!settled && !backpressured && !limitTimer) rs.resume();
    };
    const drained = () => { backpressured = false; maybeResume(); };
    gate.track(rs);
    gate.track(ws);
    const cleanup = () => {
      gate.untrack(rs);
      gate.untrack(ws);
      if (limitTimer) clearTimeout(limitTimer);
      ws.removeListener('drain', drained);
      offLimit();
      try {
        rs.destroy();
      } catch {
        /* noop */
      }
      try {
        ws.destroy();
      } catch {
        /* noop */
      }
    };
    const fail = (e) => {
      if (settled) return;
      settled = true;
      offAbort();
      cleanup();
      reject(e || new Error(lang.t('streamFailed')));
    };
    const offAbort = gate.onAbort(() => fail(ABORT));
    if (limitTake?.subscribe) offLimit = limitTake.subscribe(() => {
      if (limitTimer) clearTimeout(limitTimer);
      limitTimer = null;
      maybeResume();
    });
    rs.on('error', fail);
    ws.on('error', fail);
    if (gate.canceled) return fail(ABORT);
    rs.once('close', () => {
      if (!ended) fail(new Error('Source stream closed before end of file'));
    });
    ws.prependOnceListener('finish', () => { finished = true; });
    rs.on('data', (d) => {
      if (settled) return;
      let ok, wait;
      try {
        bytes += d.length;
        onBytes(bytes);
        if (settled) return;
        ok = ws.write(d);
        wait = limitTake ? limitTake(d.length) : 0;
      } catch (error) { return fail(error); }
      if (ok === false) {
        backpressured = true;
        rs.pause();
        ws.once('drain', drained);
      }
      if (wait > 0 && !limitTimer) {
        rs.pause();
        limitTimer = setTimeout(() => {
          limitTimer = null;
          maybeResume();
        }, wait);
      }
    });
    rs.once('end', () => {
      if (settled) return;
      ended = true;
      try { ws.end(); } catch (error) { fail(error); }
    });
    ws.on('close', () => {
      if (settled) return;
      if (!ended || !finished) return fail(new Error('Destination stream closed before write completed'));
      settled = true;
      offAbort();
      cleanup();
      resolve(bytes);
    });
  });
}

class TransferManager {
  // getConn(serverId) -> Promise<Connection>（由 ipc 注入，复用连接池）
  // knownHostsLine(host, port) -> 目标机 known_hosts 行（由 ipc 注入 hostkeys 信任库；直传防中间人）
  constructor({ getConn, storeFile, notify, knownHostsLine, endpointIdentity, retainGroup = (_groupId) => false }) {
    this.getConn = getConn;
    this.retainGroup = retainGroup;
    this.storeFile = storeFile || null;
    this.stateFile = new StateFile(this.storeFile);
    this.notify = typeof notify === 'function' ? notify : null; // 任务完成/失败系统通知回调
    this.knownHostsLine = typeof knownHostsLine === 'function' ? knownHostsLine : null;
    this.maxConcurrent = DEFAULT_CONCURRENCY;
    this.options = { notifyDone: true, notifyFail: true, verify: false, limitBytes: 0 };
    this._rateListeners = new Set();
    this.tasks = new Map();
    this.queue = [];
    this.running = 0;
    this.listener = null;
    this.persistenceError = '';
    this._saveTimer = null;
    this._load();
    this.staging = new TransferStaging(this, endpointIdentity);
    this.staging.restore();
    this.directResources = new DirectResources(this);
    setImmediate(() => this.collectStaging({ localOnly: true }));
  }

  setConcurrency(n) {
    const v = Math.max(1, Math.min(15, Number(n) || DEFAULT_CONCURRENCY));
    this.maxConcurrent = v;
    this._schedule();
    return v;
  }

  setOptions(o = {}) {
    const previousLimit = this.options.limitBytes;
    this.options = { ...this.options, ...o };
    if (previousLimit !== this.options.limitBytes) {
      this._bucket = { tokens: 0, last: Date.now() };
      for (const listener of this._rateListeners) listener();
    }
  }

  _limiter() {
    return Object.assign((n) => this._limitTake(n), { subscribe: (listener) => {
      this._rateListeners.add(listener);
      return () => { this._rateListeners.delete(listener); };
    } });
  }

  // 全局令牌桶限速：返回需要暂停的毫秒数（0 = 放行）
  _limitTake(n) {
    const limit = this.options.limitBytes || 0;
    if (!limit) return 0;
    const now = Date.now();
    const b = this._bucket || (this._bucket = { tokens: 0, last: now });
    b.tokens = Math.min(limit * 2, b.tokens + ((now - b.last) / 1000) * limit);
    b.last = now;
    // Reserve every chunk, including concurrent streams awaiting their timer.
    b.tokens -= n;
    return Math.max(0, (-b.tokens / limit) * 1000);
  }

  onUpdate(fn) {
    this.listener = fn;
  }

  pub(t) {
    let srcPath = '';
    let dstPath = '';
    if (t.kind === 'upload') {
      srcPath = t.srcLocal || t.srcPath || '';
      dstPath = `${t.serverName || ''}:${t.dstRemote || ''}`;
    } else if (t.kind === 'download') {
      srcPath = `${t.serverName || ''}:${t.srcRemote || ''}`;
      dstPath = t.dstLocal || '';
    } else {
      srcPath = `${t.serverName || ''}:${t.srcRemote || ''}`;
      dstPath = `${t.peerName || ''}:${t.dstRemote || ''}`;
    }
    return {
      id: t.id,
      kind: t.kind,
      name: t.name,
      size: t.size,
      transferred: t.transferred,
      status: t.status,
      speed: t.speed,
      error: t.error,
      groupId: t.groupId,
      completedDestination: t.completedDestination,
      serverName: t.serverName,
      peerName: t.peerName,
      direction: t.direction,
      srcPath,
      dstPath,
      filesTotal: t.filesTotal || 0,
      filesDone: t.filesDone || 0,
      recentFiles: t.recentFiles || [],
      direct: !!t.direct,
      directMode: t.directMode || '',
      directNote: t.directNote || '',
      waitConflict: !!t._waitConflict,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      verification: t.verification || 'not-requested',
      resumable: canResume(t),
      persistenceError: this.persistenceError || this.staging?.journal.error,
      recoveryReason: t.recoveryReason,
      resumeCheck: t.resumeCheck,
      stagedCount: (t.stagedUploads?.length || 0) + (t.stagedDownloads?.length || 0),
      legacyStaging: !!t.stagedUploads?.some((p) => this.staging && !this.staging.journal.list().some((e) => e.taskId === t.id && e.path === p)),
    };
  }

  // 记录一个刚完成的文件（rsync 逐文件输出），环形保留最近 RECENT_KEEP 条
  _noteFile(t, name) {
    if (!name) return;
    t.filesDone = (t.filesDone || 0) + 1;
    this._pushRecent(t, name);
  }

  // 仅追加到最近文件流（计数由调用方自行维护时使用）
  _pushRecent(t, name) {
    if (!name) return;
    if (!t.recentFiles) t.recentFiles = [];
    t.recentFiles.push({ name, at: Date.now() });
    if (t.recentFiles.length > RECENT_KEEP) t.recentFiles.splice(0, t.recentFiles.length - RECENT_KEEP);
  }

  emit(t) {
    if (this.listener) {
      try { this.listener(this.pub(t)); }
      catch (error) { console.error('Transfer update listener failed:', error && error.message ? error.message : String(error)); }
    }
    this.saveSoon();
  }

  // 裁剪任务表：运行/排队中的全保留；其余（暂停/完成/失败/取消）只留最近 KEEP_FINISHED 条
  _prune() {
    const active = [];
    const rest = [];
    for (const t of this.tasks.values()) {
      if (!['done', 'canceled'].includes(t.status) || t.stagedUploads?.length || t.stagedDownloads?.length || t._cleaning || this._retained(t)) active.push(t);
      else rest.push(t);
    }
    if (rest.length <= KEEP_FINISHED) return false;
    rest.sort((a, b) => (b.finishedAt || b.startedAt || 0) - (a.finishedAt || a.startedAt || 0));
    const keep = new Set(active);
    for (let i = 0; i < KEEP_FINISHED; i++) keep.add(rest[i]);
    let removed = 0;
    for (const [id, t] of this.tasks) {
      if (!keep.has(t)) {
        this.tasks.delete(id);
        removed += 1;
      }
    }
    return removed > 0;
  }

  // ---- 持久化（用于跨重启断点续传）。异步原子写，绝不阻塞主进程事件循环 ----
  saveSoon() {
    if (!this.storeFile || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._persistNow();
    }, SAVE_DEBOUNCE);
  }

  async flush() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    return this._persistNow();
  }

  _retained(task) {
    return !!task.groupId && this.retainGroup(task.groupId);
  }

  getTask(id) {
    const task = this.tasks.get(id);
    return task && this.pub(task);
  }

  async _persistNow() {
    if (!this.storeFile || this.stateFile.warning?.locked) return false;
    if (this._writePromise) {
      this._dirty = true;
      return this._writePromise;
    }
    this._writePromise = this._writeRecoveryLoop();
    try { return await this._writePromise; }
    finally { this._writePromise = null; }
  }

  async _writeRecoveryLoop() {
    this._writing = true;
    const previousError = this.persistenceError;
    try {
      do {
      this._dirty = false;
      this._prune();
      // recentFiles 仅用于实时展示，不落盘（避免大目录把 transfers.json 撑大）
      const data = [...this.tasks.values()].map((t) => {
        return serializeTask(t, this.pub(t));
      });
      const tmp = this.storeFile + '.tmp';
      await fsp.mkdir(path.dirname(this.storeFile), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
      await fsp.rename(tmp, this.storeFile);
      this.persistenceError = '';
      } while (this._dirty);
    } catch (error) {
      this.persistenceError = `Unable to save transfer recovery data: ${error.message}`;
    } finally {
      this._writing = false;
      if (this.listener && previousError !== this.persistenceError) {
        for (const task of this.tasks.values()) this.listener(this.pub(task));
      }
    }
    return !this.persistenceError;
  }

  _load() {
    const saved = this.stateFile.load(validTransfers);
    if (!saved) {
      if (this.stateFile.warning?.locked) this.persistenceError = 'Transfer recovery data is read-only';
      return;
    }
    for (const record of saved) {
      const task = migrateTask(record);
      this.tasks.set(task.id, task);
    }
    if (this._prune()) void this._persistNow();
  }

  list() {
    this._prune();
    return [...this.tasks.values()].map((t) => this.pub(t));
  }

  // 是否存在运行中/排队中的任务（关窗确认用）
  hasActive() {
    for (const t of this.tasks.values()) {
      if (t.status === 'running' || t.status === 'queued') return true;
    }
    return false;
  }

  _md5Local(p) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('md5');
      const rs = fs.createReadStream(p);
      rs.on('data', (d) => hash.update(d))
        .on('end', () => resolve(hash.digest('hex')))
        .on('error', reject);
    });
  }

  // Verify staging before replacing a completed destination. null means unavailable.
  async _verifyChecksum(t, stagedRemote, stagedLocal) {
    const remoteMd5 = async (conn, p) => {
      const r = await conn.exec(`md5sum ${shq(p)}`, 60000);
      const h = (r.stdout || '').trim().split(/\s+/)[0] || '';
      return /^[0-9a-f]{32}$/.test(h) ? h : null;
    };
    if (t.kind === 'upload') {
      const conn = await this._conn(t.serverId);
      const [local, remote] = await Promise.all([this._md5Local(t.srcLocal), remoteMd5(conn, stagedRemote || t.dstRemote)]);
      if (!local || !remote) return null;
      return local === remote;
    }
    if (t.kind === 'download') {
      const conn = await this._conn(t.serverId);
      const [local, remote] = await Promise.all([this._md5Local(stagedLocal || t.dstLocal), remoteMd5(conn, t.srcRemote)]);
      if (!local || !remote) return null;
      return local === remote;
    }
    return null;
  }

  async _checkStaged(t, gate, remotePath, localPath) {
    if (!this.options.verify) { t.verification = 'not-requested'; return; }
    const ok = await this._verifyChecksum(t, remotePath, localPath);
    assertActive(gate);
    t.verification = ok === null ? 'unavailable' : ok ? 'verified' : 'failed';
    if (ok === false) throw new Error('Transfer checksum mismatch. The completed destination was preserved.');
  }

  _add(job) {
    const id = job.id || `tf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const t = {
      id,
      kind: job.kind,
      name: job.name,
      size: job.size || 0,
      transferred: job.transferred || 0,
      status: 'queued',
      speed: 0,
      error: '',
      groupId: job.groupId || '',
      serverId: job.serverId,
      serverName: job.serverName || '',
      peerId: job.peerId,
      peerName: job.peerName || '',
      srcLocal: job.srcLocal,
      dstLocal: job.dstLocal,
      srcRemote: job.srcRemote,
      dstRemote: job.dstRemote,
      direction: job.direction,
      ignoreExisting: !!job.ignoreExisting,
      direct: false,
      directMode: '',
      directNote: '',
      filesTotal: 0,
      filesDone: 0,
      recentFiles: [],
      startedAt: 0,
      finishedAt: 0,
      _gate: null,
    };
    this.tasks.set(id, t);
    this.queue.push(id);
    this.emit(t);
    this._schedule();
    return this.pub(t);
  }

  addMany(jobs) {
    this.stateFile.assertWritable();
    const out = jobs.map((j) => this._add(j));
    this._prune();
    return out;
  }

  // 任务的目标端唯一键：两个任务写同一目标会交错损坏数据（尤其断点续传的追加写）
  _targetKey(t) {
    const target = this._target(t);
    return `${target.endpoint}:${target.path}`;
  }

  _target(t) {
    if (t.kind === 'download') {
      const resolved = path.resolve(t.dstLocal || '.');
      return { endpoint: 'local', path: process.platform === 'win32' ? resolved.toLowerCase() : resolved, separator: path.sep };
    }
    return { endpoint: 'remote:' + (t.kind === 'relay' ? t.peerId : t.serverId),
      path: path.posix.normalize(t.dstRemote || '.').replace(/\/$/, '') || '/', separator: '/' };
  }

  _targetsConflict(a, b) {
    const first = this._target(a), second = this._target(b);
    if (first.endpoint !== second.endpoint) return false;
    const prefix = (target) => target.path.endsWith(target.separator) ? target.path : target.path + target.separator;
    return first.path === second.path || first.path.startsWith(prefix(second)) || second.path.startsWith(prefix(first));
  }

  _schedule() {
    const runningTasks = [];
    for (const t of this.tasks.values()) {
      if (t.status === 'running' || t._cleaning) runningTasks.push(t);
    }
    let deferred = 0; // 本轮被互斥推迟的任务数；等于队列长度时说明全冲突，避免空转
    while (this.running < this.maxConcurrent && this.queue.length && deferred < this.queue.length) {
      const id = this.queue.shift();
      const t = this.tasks.get(id);
      if (!t || t.status !== 'queued') continue;
      if (runningTasks.some((active) => this._targetsConflict(t, active))) {
        // 同目标互斥：推回队尾，等占用者结束后由其 finally 的 _schedule 再次调度
        this.queue.push(id);
        if (!t._waitConflict) {
          t._waitConflict = true;
          this.emit(t);
        }
        deferred += 1;
        continue;
      }
      runningTasks.push(t);
      this._launch(t);
    }
  }

  async _launch(t) {
    this.running++;
    delete t.completedDestination;
    t.status = 'running';
    t._waitConflict = false;
    t.error = '';
    t.speed = 0;
    t.startedAt = t.startedAt || Date.now();
    const gate = makeGate();
    t._gate = gate;
    this.emit(t);
    const makeProgress = () => {
      let last = Date.now();
      let lastBytes = t.transferred || 0;
      return (delta, size) => {
        t.transferred = (t._baseOffset || 0) + delta;
        const n = Date.now();
        if (n - last >= EMIT_MS || t.transferred >= size) {
          const dt = (n - last) / 1000;
          t.speed = dt > 0 ? Math.max(0, (t.transferred - lastBytes) / dt) : t.speed;
          last = n;
          lastBytes = t.transferred;
          if (size) t.size = size;
          this.emit(t);
        }
      };
    };
    try {
      if (t._cleanupPromise) await t._cleanupPromise;
      assertActive(gate);
      if (t.kind === 'upload') await this._runUpload(t, gate, makeProgress());
      else if (t.kind === 'download') await this._runDownload(t, gate, makeProgress());
      else if (t.kind === 'relay') await this._runRelay(t, gate);
      else throw new Error(lang.t('invalidConfig', { detail: 'transfer kind' }));
      t.speed = 0;
      t.transferred = t.size;
      t.finishedAt = Date.now();
      if (this.options.verify && (t._isTree || t.kind === 'relay')) t.verification = 'unavailable';
      assertActive(gate);
      t.status = 'done';
    } catch (e) {
      t.speed = 0;
      if (e && e.aborted) {
        // 暂停保留现场；取消则清理半成品
        if (t._wantCancel) {
          t.status = 'canceled';
          await this._cleanup(t);
        } else {
          t.status = 'paused';
        }
      } else {
        t.status = 'error';
        t.error = humanErr(e);
      }
    } finally {
      t._gate = null;
      t._restart = false;
      this.running = Math.max(0, this.running - 1);
      this.emit(t);
      if (t.status === 'done' && this.notify && this.options.notifyDone) this.notify(t, false);
      else if (t.status === 'error' && this.notify && this.options.notifyFail) this.notify(t, true);
      this._schedule();
    }
  }

  // 队列排序：上移/下移（仅对排队中的任务有效，运行中的不可抢占）
  move(id, dir) {
    const i = this.queue.indexOf(id);
    if (i < 0) return false;
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= this.queue.length) return false;
    const tmp = this.queue[i];
    this.queue[i] = this.queue[j];
    this.queue[j] = tmp;
    return true;
  }

  pauseAll() {
    for (const id of [...this.queue]) this.pause(id);
    for (const [id, t] of this.tasks) if (t.status === 'running') this.pause(id);
    return true;
  }

  resumeAll() {
    for (const [id, t] of this.tasks) if (t.status === 'paused') this.resume(id, false);
    return true;
  }

  cancelMany(ids) {
    for (const id of ids || []) this.cancel(id);
    return true;
  }

  retryFailed() {
    for (const [id, t] of this.tasks) if (t.status === 'error') this.resume(id, true);
    return true;
  }

  async _cleanup(t) {
    const staged = await this.staging.cleanup(t);
    const direct = await this.directResources.cleanupTask(t.id);
    return staged && direct;
  }
  _stage(t, key, staged, target, connection) { return this.staging.stage(t, key, staged, target, connection); }
  _unstage(t, key, staged) { return this.staging.unstage(t, key, staged); }
  async collectStaging(options) {
    await this.staging.collect(options);
    await this.directResources.collect(options);
  }

  async _verified(t, key, run) {
    const checks = t._resumeChecks || (t._resumeChecks = new Map());
    let last = 0;
    const publish = (force = false) => {
      const now = Date.now();
      if (!force && now - last < EMIT_MS) return;
      last = now;
      t.resumeCheck = checks.size ? {
        bytes: [...checks.values()].reduce((sum, v) => sum + v.bytes, 0),
        total: [...checks.values()].reduce((sum, v) => sum + v.total, 0),
        files: checks.size,
      } : undefined;
      this.emit(t);
    };
    try { return await run((value) => { checks.set(key, value); publish(); }); }
    finally { checks.delete(key); publish(true); }
  }

  async _conn(id) {
    const c = await this.getConn(id);
    if (!c) throw new Error(lang.t('connectionMissing'));
    return c;
  }

  // ---- 上传：本地 → 远程。文件直传；目录交给 _uploadTree 边遍历边传（不阻塞预扫描） ----
  async _runUpload(t, gate, onProgress) {
    const conn = await this._conn(t.serverId);
    const localStat = await fsp.lstat(t.srcLocal);
    if (localStat.isDirectory()) return this._uploadTree(t, gate);
    if (!localStat.isFile()) throw new Error('Unsupported file or symbolic link: ' + t.srcLocal);
    const sftp = await conn.sftp();
    t.size = localStat.size;
    await conn.mkdirpRemote(posixDir(t.dstRemote));
    const version = `${localStat.size}:${localStat.mtimeMs}`;
    if (t.sourceVersion && t.sourceVersion !== version) throw new Error('Source file changed since this transfer started. Start a new transfer.');
    t.sourceVersion = version;
    const staged = uploadPart(t.dstRemote, t.id);
    await this._stage(t, 'stagedUploads', staged, t.dstRemote, conn);
    const offset = t._restart ? 0 : await this._verified(t, staged, (progress) => verifiedOffset(sftp, t.srcLocal, staged, t.size, true, gate, progress));
    t._baseOffset = offset;
    t.transferred = offset;
    this.emit(t);
    await this._uploadOneFile(gate, sftp, t.srcLocal, staged, t.size, offset, (abs) =>
      onProgress(abs - offset, t.size),
    );
    const finalStat = await fsp.stat(t.srcLocal);
    if (`${finalStat.size}:${finalStat.mtimeMs}` !== version) throw new Error('Source file changed during upload. Destination was not replaced.');
    const committed = await remoteStat(sftp, staged);
    if (committed.size !== t.size) throw new Error('Staged upload size mismatch');
    await this._checkStaged(t, gate, staged);
    assertActive(gate);
    await commitUpload(sftp, staged, t.dstRemote);
    t.completedDestination = { size: committed.size, mtime: committed.mtime * 1000 };
    await this._unstage(t, 'stagedUploads', staged);
  }

  // 上传单个文件：0 字节直接建空文件（避免空流触发 SFTP Failure）；offset 由调用方算好传入
  async _uploadOneFile(gate, sftp, localAbs, remoteAbs, size, offset, onBytes) {
    assertActive(gate);
    if (size > 0 && offset === size) { if (onBytes) onBytes(size); return; }
    if (size === 0 && offset === 0) {
      await new Promise((res, rej) => sftp.writeFile(remoteAbs, Buffer.alloc(0), (e) => (e ? rej(e) : res())));
      if (onBytes) onBytes(0);
      return;
    }
    const local = fs.createReadStream(localAbs, { start: offset, highWaterMark: STREAM_CHUNK * 2 });
    const remote = remoteWriter(sftp, remoteAbs, offset);
    const bytes = await pump(local, remote, (d) => onBytes && onBytes(offset + d), gate, this._limiter());
    if (bytes !== size - offset) throw new Error('Source upload length changed');
  }

  // 目录上传：本地 readdir 渐进展开 + 有界文件并发，总量/文件数随遍历回填
  async _uploadTree(t, gate) {
    t._isTree = true;
    const conn = await this._conn(t.serverId);
    const sftp = await conn.sftp();
    const srcRoot = t.srcLocal;
    await this._runTree(
      t,
      gate,
      [{ key: srcRoot, isDir: true, size: 0, abs: srcRoot, remote: t.dstRemote }],
      // Only traverse regular files and directories. Link cycles must not escape the selected tree.
      async (j) => {
        await conn.mkdirpRemote(j.remote);
        const names = await fsp.readdir(j.abs, { withFileTypes: true });
        const children = [];
        for (const d of names) {
          const abs = path.join(j.abs, d.name);
          const remote = posixJoin(j.remote, d.name);
          const stat = await fsp.lstat(abs);
          if (!stat.isFile() && !stat.isDirectory()) throw new Error('Unsupported file or symbolic link: ' + abs);
          const isDir = stat.isDirectory();
          const size = isDir ? 0 : stat.size;
          children.push({ key: abs, isDir, size, abs, remote });
        }
        return children;
      },
      // 传输一个文件：逐文件断点续传（远程已有部分则追加）
      async (j, report) => {
        const before = await fsp.stat(j.abs);
        if (before.size !== j.size) throw new Error('Source file changed since directory listing');
        const staged = uploadPart(j.remote, t.id);
        await this._stage(t, 'stagedUploads', staged, j.remote, conn);
        const offset = t._restart ? 0 : await this._verified(t, staged, (progress) => verifiedOffset(sftp, j.abs, staged, j.size, true, gate, progress));
        await this._uploadOneFile(gate, sftp, j.abs, staged, j.size, offset, report);
        const after = await fsp.stat(j.abs);
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Source file changed during directory upload');
        if ((await remoteStat(sftp, staged)).size !== j.size) throw new Error('Staged upload size mismatch');
        assertActive(gate);
        await commitUpload(sftp, staged, j.remote);
        await this._unstage(t, 'stagedUploads', staged);
      },
      (j) => j.abs.slice(srcRoot.length).split(path.sep).join('/').replace(/^\/+/, ''),
    );
  }

  // ---- 下载：远程 → 本地（.scpart → 完成改名）。文件直传；目录交给 _downloadTree ----
  async _runDownload(t, gate, onProgress) {
    const conn = await this._conn(t.serverId);
    const rstat = await conn.statRemote(t.srcRemote);
    if (rstat.type === 'dir') return this._downloadTree(t, gate);
    const sftp = await conn.sftp();
    t.size = rstat.size;
    const version = `${rstat.size}:${rstat.mtime}`;
    if (t.sourceVersion && t.sourceVersion !== version) throw new Error('Source file changed since this transfer started. Start a new transfer.');
    t.sourceVersion = version;
    await fsp.mkdir(path.dirname(t.dstLocal), { recursive: true });
    const part = uploadPart(t.dstLocal, t.id);
    await this._stage(t, 'stagedDownloads', part, t.dstLocal);
    const before = await remoteStat(sftp, t.srcRemote);
    if (`${before.size}:${before.mtime * 1000}` !== version) throw new Error('Source file changed before download');
    const offset = t._restart ? 0 : await this._verified(t, part, (progress) => verifiedOffset(sftp, part, t.srcRemote, t.size, false, gate, progress));
    t._baseOffset = offset;
    t.transferred = offset;
    this.emit(t);
    t.completedDestination = await this._downloadOneFile(gate, sftp, t.srcRemote, t.dstLocal, t.size, offset, (abs) =>
      onProgress(abs - offset, t.size), before, () => this._checkStaged(t, gate, undefined, part), part);
    await this._unstage(t, 'stagedDownloads', part);
  }

  // 下载单个文件：写 .scpart，完成后原子改名；offset 由调用方算好传入
  async _downloadOneFile(gate, sftp, remoteAbs, localAbs, size, offset, onBytes, before, verify, stagedPath) {
    assertActive(gate);
    before = before || await remoteStat(sftp, remoteAbs);
    if (before.size !== size) throw new Error('Source file changed before download');
    const part = stagedPath || localAbs + PART_SUFFIX;
    if (size === 0 && offset === 0) {
      await fsp.writeFile(part, Buffer.alloc(0));
      if (onBytes) onBytes(0);
    } else if (offset < size) {
      const remote = sftp.createReadStream(remoteAbs, { start: offset, chunkSize: STREAM_CHUNK });
      const local = fs.createWriteStream(part, { flags: offset ? 'a' : 'w' });
      const bytes = await pump(remote, local, (d) => onBytes && onBytes(offset + d), gate, this._limiter());
      if (bytes !== size - offset) throw new Error('Source download length changed. Destination was preserved.');
    } else if (onBytes) onBytes(size);
    const after = await remoteStat(sftp, remoteAbs);
    const committed = await fsp.lstat(part);
    if (before.size !== after.size || before.mtime !== after.mtime || !committed.isFile() || committed.size !== size) {
      throw new Error('Source file changed during download. Destination was preserved.');
    }
    if (verify) await verify();
    assertActive(gate);
    await fsp.rename(part, localAbs);
    return { size, mtime: committed.mtimeMs, dev: committed.dev, ino: committed.ino };
  }

  // Validate every directory level before scheduling children.
  async _downloadTree(t, gate) {
    t._isTree = true;
    const conn = await this._conn(t.serverId);
    const sftp = await conn.sftp();
    const srcRoot = t.srcRemote;
    await this._runTree(
      t,
      gate,
      [{ key: srcRoot, isDir: true, size: 0, remote: srcRoot, local: t.dstLocal }],
      // 展开一个远程目录：建本地目录 + 列远程子项（readdir 自带属性，无额外往返）
      async (j) => {
        await fsp.mkdir(j.local, { recursive: true });
        if (!(await fsp.lstat(j.local)).isDirectory()) throw new Error('Destination directory is a symbolic link: ' + j.local);
        const listing = await withTimeout(conn.listDir(j.remote), DIR_LIST_TIMEOUT, j.remote);
        return transferEntries(listing.entries, { local: true, recursive: true }).map((e) => ({
          key: posixJoin(j.remote, e.name),
          isDir: e.type === 'dir',
          size: e.size || 0,
          remote: posixJoin(j.remote, e.name),
          local: path.join(j.local, e.name),
        }));
      },
      // 传输一个文件：逐文件 .scpart 断点续传
      async (j, report) => {
        const before = await remoteStat(sftp, j.remote);
        if (before.size !== j.size) throw new Error('Source file changed since directory listing');
        const part = uploadPart(j.local, t.id);
        await this._stage(t, 'stagedDownloads', part, j.local);
        const offset = t._restart ? 0 : await this._verified(t, part, (progress) => verifiedOffset(sftp, part, j.remote, j.size, false, gate, progress));
        await this._downloadOneFile(gate, sftp, j.remote, j.local, j.size, offset, report, before, undefined, part);
        await this._unstage(t, 'stagedDownloads', part);
      },
      (j) => j.remote.slice(srcRoot.length).replace(/^\/+/, ''),
    );
  }

  // ---- 中继：服务器 A → 服务器 B。优先服务器直传（数据不过本机，同机/同机房快数十倍），不可达自动回退本机内存中继 ----
  async _runRelay(t, gate) {
    const a = await this._conn(t.serverId);
    const b = await this._conn(t.peerId);
    try {
      const done = await this._runRelayDirect(t, gate, a, b);
      if (done) {
        t.direct = true;
        t.speed = 0;
        if (t.size) t.transferred = t.size; // 目录总量若仍在后台统计，保留已采样到的传输量
        return;
      }
    } catch (e) {
      if (e && e.aborted) throw e;
      if (t.directCleanupPending) throw e;
      t.direct = false; // 直传不可用/中断 → 静默回退本机中继，保证一定能传
    }
    await this._runRelayPump(t, gate, a, b);
  }

  // 服务器直传：在源 A 上生成临时密钥、把公钥临时注入目标 B，由 A 用 rsync/scp 直接推到 B，结束即焚
  // 返回 true=直传完成；抛出异常=不可用（调用方回退）
  async _runRelayDirect(t, gate, connA, connB) {
    t.directCleanupPending = false;
    if (!await this.directResources.cleanupTask(t.id)) {
      t.directCleanupPending = true;
      throw new Error('Direct-transfer cleanup is pending; reconnect the original servers first');
    }
    const cfgB = connB.cfg || {};
    const host = cfgB.host;
    const port = cfgB.port || 22;
    const user = cfgB.username || 'root';
    if (!host) throw new Error(lang.t('hostRequired'));
    // tag 格式：sckey- + 8 位随机 hex（GC 端用 / sckey-[a-z0-9]{8}$/ 精确匹配，
    // 避免误删 authorized_keys 中碰巧以 sc 开头 8 位的用户自有密钥注释）
    const tag = 'sckey-' + crypto.randomBytes(4).toString('hex');
    const dir = '/tmp/.' + tag;
    const key = dir + '/k';
    const script = dir + '/run.sh';
    const rcfile = dir + '/rc';
    const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
    const wf = (s, p, b) => new Promise((res, rej) => s.writeFile(p, b, (e) => (e ? rej(e) : res())));

    const sa = await connA.sftp();
    const top = await connA.statRemote(t.srcRemote);
    const isDir = top.type === 'dir';

    // 0) 目标机指纹：必须已经通过本机连接并记录在信任库，写进源机临时 known_hosts（随临时目录即焚）。
    //    取不到说明目标机从未成功连接过 —— 放弃直传，回退本机中继。
    const khLine = this.knownHostsLine ? this.knownHostsLine(host, port) : null;
    if (!khLine) throw new Error(lang.t('hostVerify'));
    const khfile = dir + '/known_hosts';
    let ownership = await this.directResources.register(t, connA, connB, tag);
    try {
      const created = await connA.exec(`umask 077; mkdir -- ${dir} && printf '%s' ${q(ownership.owner)} >${dir}/owner`);
      if (created.code !== 0 || created.signal) throw new Error('Cannot create owned direct-transfer scratch');
      await wf(sa, khfile, Buffer.from(khLine + '\n'));
      // Setup failures also pass through the exact-directory cleanup below.
      await connA.exec(`ssh-keygen -t ed25519 -N '' -f ${key} -q`);
      const pubRaw = (await connA.exec(`cat ${key}.pub`)).stdout.trim();
      const marked = pubRaw.split(' ').slice(0, 2).join(' ') + ' ' + tag; // 用随机 tag 作注释，便于精确删除
      ownership = await this.directResources.recordPublicKey(ownership, marked);
      // 2) 临时把公钥注入目标 authorized_keys
      const inserted = await connB.exec(keyCommand(`(test -f ~/.ssh/authorized_keys || (umask 077; touch ~/.ssh/authorized_keys)) && (grep -Fxq -- ${q(marked)} ~/.ssh/authorized_keys || printf '%s\\n' ${q(marked)} >> ~/.ssh/authorized_keys)`));
      if (inserted.code !== 0 || inserted.signal) throw new Error('Cannot install direct-transfer public key');
      const sshOpt = `-i ${key} -p ${port} -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${khfile} -o BatchMode=yes -o ConnectTimeout=8`;
      // 3) 探测源能否免密直连目标（连不通就直接回退，不浪费时间）
      const probe = await connA.exec(`timeout 15 ssh ${sshOpt} ${q(user + '@' + host)} 'echo DIRECT_OK'; echo "__P=$?"`, 20000);
      if (!/DIRECT_OK/.test(probe.stdout)) throw new Error(lang.t('connectionMissing'));
      t.direct = true; // 确定走直传，运行中即可在界面显示
      // 4) 总大小：单文件用 stat；目录不做阻塞式全量 du（几十万文件要遍历数分钟，会造成“开始前干等/0速度”），
      //    改为后台异步估算，算完再回填，传输本身立即开始
      t.size = isDir ? 0 : top.size;
      if (isDir) {
        connA
          .exec(`du -sb ${q(t.srcRemote)}`, 30 * 60 * 1000)
          .then((r) => {
            const n = parseInt(r.stdout);
            if (n && gate && !gate.canceled) {
              t.size = n;
              this.emit(t);
            }
          })
          .catch(() => {});
        // 后台统计文件总数（同样不阻塞开传），用于 文件 x/y
        connA
          .exec(`find ${q(t.srcRemote)} -type f | wc -l`, 30 * 60 * 1000)
          .then((r) => {
            const n = parseInt(r.stdout);
            if (n && gate && !gate.canceled) {
              t.filesTotal = n;
              this.emit(t);
            }
          })
          .catch(() => {});
      }
      // 5) 目标落点目录
      await connB.exec(`mkdir -p ${q(isDir ? t.dstRemote : posixDir(t.dstRemote))}`);
      // Safe direct path requires rsync on both ends; otherwise use staged SFTP relay.
      const dst = user + '@' + host;
      const cap = await connA.exec(
        `s(){ command -v $1 >/dev/null 2>&1 && echo y || echo n; }; echo "src rsync=$(s rsync) tar=$(s tar) scp=$(s scp)"; ` +
          `timeout 12 ssh ${sshOpt} ${q(dst)} 'r(){ command -v $1 >/dev/null 2>&1 && echo y || echo n; }; echo "dst rsync=$(r rsync) tar=$(r tar) scp=$(r scp)"'`,
        20000,
      );
      const capText = (cap.stdout || '').replace(/\s+/g, ' ').trim();
      const has = (side, tool) => new RegExp(side + ' .*?' + tool + '=y').test(capText);
      const useRsync = has('src', 'rsync') && has('dst', 'rsync');
      if (!useRsync) throw new Error('Safe direct transfer requires rsync on both servers; using local SFTP relay');
      const logf = dir + '/out.log';
      const notefile = dir + '/note';
      const modefile = dir + '/mode';
      t.directNote = 'caps[' + capText + ']';
      // 各形态参数
      const rsyncSrc = isDir ? q(t.srcRemote + '/.') : q(t.srcRemote);
      const rsyncDst = isDir ? q(dst + ':' + t.dstRemote + '/') : q(dst + ':' + t.dstRemote);
      const sshVar = `ssh ${sshOpt}`;
      let modeLines = '';
      if (useRsync) {
        // rsync：两端都有时最优，支持增量续传；--out-format 逐文件回传已完成文件名（@@前缀，stdout 实时流出），错误仍进日志
        // Use the same skip-existing policy as the fallback relay.
        const bandwidth = Number(this.options.limitBytes);
        const flags = '-aW --numeric-ids' + (t.ignoreExisting ? ' --ignore-existing' : '')
          + (Number.isFinite(bandwidth) && bandwidth > 0 ? ' --bwlimit=' + Math.max(1, Math.floor(bandwidth / 1024)) : '');
        modeLines +=
          `if rsync ${flags} --out-format='@@%n' -e ${q(sshVar)} -- ${rsyncSrc} ${rsyncDst} 2>>${logf}; then echo rsync >${modefile}; echo 0 >${rcfile}; exit 0; ` +
          `else echo "rsync:$(tail -c 180 ${logf}|tr '\\n' ' ')" >>${notefile}; fi\n`;
      }
      modeLines += `echo 1 >${rcfile}\n`;
      const body = '#!/bin/bash\nset +e\nrm -f ' + logf + ' ' + notefile + ' ' + modefile + '\n' + modeLines;
      await wf(sa, script, Buffer.from(body));
      // 取消：杀掉源端本次直传相关进程（命令行含随机 tag）
      const killRemote = () => {
        connA.exec(`pkill -f '[s]${tag.slice(1)}'`).catch(() => {});
      };
      const offAbort = gate.onAbort(killRemote);
      if (gate.canceled) {
        offAbort();
        throw ABORT; // 取消发生在准备阶段：不启动远程传输，直接走中止流程（finally 仍会清理临时密钥）
      }
      // 进度：每秒在目标端统计已落盘字节；首次采样作为基线扣除（目标目录已有旧数据时进度不虚高）
      let lastBytes = 0;
      let lastTime = Date.now();
      let baseline = null;
      const timer = setInterval(async () => {
        try {
          const cmd = isDir ? `du -sb ${q(t.dstRemote)} 2>/dev/null | cut -f1` : `stat -c %s ${q(t.dstRemote)} 2>/dev/null`;
          const n = parseInt((await connB.exec(cmd, 8000)).stdout) || 0;
          if (baseline === null) baseline = n;
          const effective = Math.max(0, n - baseline);
          const now = Date.now();
          const dt = (now - lastTime) / 1000;
          if (dt > 0) t.speed = Math.max(0, (effective - lastBytes) / dt);
          lastBytes = effective;
          lastTime = now;
          t.transferred = t.size ? Math.min(effective, t.size) : effective;
          this.emit(t);
        } catch {
          /* 进度采样失败不影响传输 */
        }
      }, 2000);
      let ok = false;
      let tail = '';
      try {
        // 流式执行：rsync 的 @@文件名 行实时解析为文件计数/最近文件流（节流广播，避免海量文件刷屏）
        let lastFileEmit = 0;
        const run = await connA.execStream(`bash ${script}`, {
          timeout: 24 * 3600 * 1000,
          onLine: (line) => {
            if (!line.startsWith('@@')) return;
            const nm = line.slice(2).trim();
            if (!nm || nm.endsWith('/')) return; // 目录行（rsync 以 / 结尾）不计入文件
            this._noteFile(t, nm);
            const now = Date.now();
            if (now - lastFileEmit >= 500) {
              lastFileEmit = now;
              this.emit(t);
            }
          },
        });
        tail = (run.stderr || '').slice(-300);
        const rcOut = await connA.exec(`cat ${rcfile} 2>/dev/null`);
        ok = /(^|\s)0(\s|$)/.test((rcOut.stdout || '').trim());
        const safeCat = async (p) => {
          try {
            return ((await connA.exec(`cat ${p} 2>/dev/null`)).stdout || '').trim();
          } catch {
            return '';
          }
        };
        t.directMode = await safeCat(modefile);
        const note = await safeCat(notefile);
        if (note) t.directNote += ' | failed: ' + note;
      } finally {
        clearInterval(timer);
        offAbort();
      }
      if (gate.canceled) throw ABORT;
      if (!ok) throw new Error(lang.t('transferFailed', { detail: tail + ' ' + (t.directNote || '') }));
      t.directNote += ' | mode=' + (t.directMode || '?');
      this.emit(t);
    } finally {
      t.directCleanupPending = !await this.directResources.cleanup(ownership);
    }
    if (t.directCleanupPending) throw new Error('Direct-transfer cleanup is pending; ownership is retained for reconnect');
    return true;
  }

  // 本机内存中继（直传不可用时的兜底，数据经本机转发）
  async _runRelayPump(t, gate, a, b) {
    const [sa, sb] = await Promise.all([a.sftp(), b.sftp()]);
    const top = await a.statRemote(t.srcRemote);
    const topIsDir = top.type === 'dir';
    await b.mkdirpRemote(topIsDir ? t.dstRemote : posixDir(t.dstRemote));
    if (topIsDir) {
      t.filesTotal = 0;
      t.filesDone = 0;
      await this._relayTree(t, gate, a, b, sa, sb, t.srcRemote, t.dstRemote);
      t.transferred = t.size;
      return;
    }
    t.size = top.size;
    const version = `${top.size}:${top.mtime}`;
    if (t.sourceVersion && t.sourceVersion !== version) throw new Error('Relay source changed since this transfer started');
    t.sourceVersion = version;
    await this._relayOneFile(t, gate, sa, sb, t.srcRemote, t.dstRemote, top.size, (d) => {
      t.transferred = d;
      this.emit(t);
    }, b);
    t.transferred = t.size;
    t.filesDone = 1;
    this._pushRecent(t, t.name);
  }

  // 单个文件中继（断点续传；0 字节直接建空文件，避免空流触发 SFTP Failure）
  async _relayOneFile(t, gate, sa, sb, srcAbs, dstAbs, size, onBytes, destinationConnection) {
    assertActive(gate);
    const staged = uploadPart(dstAbs, t.id);
    if (t.ignoreExisting && await remoteExists(sb, dstAbs)) {
      if (t.stagedUploads?.includes(staged)) {
        const entry = this.staging.journal.list().find((item) => item.taskId === t.id && item.path === staged);
        if (!entry || !await this.staging.erase(entry)) throw new Error('Unable to remove a skipped file’s temporary copy');
      }
      onBytes?.(size);
      return;
    }
    const before = await remoteStat(sa, srcAbs);
    if (before.size !== size) throw new Error('Relay source changed before transfer');
    await this._stage(t, 'stagedUploads', staged, dstAbs, destinationConnection);
    const offset = t._restart ? 0 : await this._verified(t, staged, (progress) => verifiedRemoteOffset(sa, sb, srcAbs, staged, size, gate, progress));
    assertActive(gate);
    if (size === 0 && offset === 0) {
      await new Promise((res, rej) => sb.writeFile(staged, Buffer.alloc(0), (e) => (e ? rej(e) : res())));
      onBytes && onBytes(0);
    } else if (offset < size) {
      const bytes = await pump(
        sa.createReadStream(srcAbs, { start: offset, chunkSize: STREAM_CHUNK }),
        remoteWriter(sb, staged, offset),
        (d) => onBytes && onBytes(offset + d), gate, this._limiter(),
      );
      if (bytes !== size - offset) throw new Error('Relay source length changed');
    } else if (onBytes) onBytes(size);
    const after = await remoteStat(sa, srcAbs);
    if (after.size !== before.size || after.mtime !== before.mtime || (await remoteStat(sb, staged)).size !== size) {
      throw new Error('Relay source changed. Destination was preserved.');
    }
    assertActive(gate);
    if (t.ignoreExisting) await commitIfMissing(sb, staged, dstAbs);
    else await commitUpload(sb, staged, dstAbs);
    await this._unstage(t, 'stagedUploads', staged);
  }

  // 目录任务的通用骨架：BFS 边遍历边传 + 有界文件并发 + 节流进度/速度 + 单文件错误汇总。
  // expand(j) 展开一个目录项为子项数组（含建目标目录）；transferFile(j, report) 传输单个文件，
  // report(absInFile) 上报文件内绝对字节位置；relName(j) 生成最近文件流里的相对路径展示。
  async _runTree(t, gate, jobs, expand, transferFile, relName) {
    let totalBytes = 0;
    let doneFilesBytes = 0;
    let filesTotal = 0;
    let filesDone = 0;
    const inflight = new Map();
    let running = 0;
    let lastEmit = 0;
    let lastBytes = 0;
    let lastTime = Date.now();
    const errors = [];
    let errorsDropped = 0; // 超出封顶后只计数，防止极端目录（如整树无权限）把内存撑爆
    const curDone = () => {
      let s = doneFilesBytes;
      for (const v of inflight.values()) s += v;
      return s;
    };
    const emit = (force) => {
      const now = Date.now();
      if (!force && now - lastEmit < EMIT_MS) return;
      const dt = (now - lastTime) / 1000;
      const done = curDone();
      if (dt > 0) t.speed = Math.max(0, (done - lastBytes) / dt);
      lastEmit = now;
      lastTime = now;
      lastBytes = done;
      t.size = totalBytes;
      t.transferred = done;
      t.filesTotal = filesTotal;
      t.filesDone = filesDone;
      this.emit(t);
    };
    const handle = async (j) => {
      if (gate.canceled) throw ABORT;
      if (j.isDir) {
        const children = await expand(j);
        for (const c of children) {
          if (!c.isDir) {
            totalBytes += c.size || 0;
            filesTotal += 1;
          }
          jobs.push(c);
        }
        emit(false);
      } else {
        inflight.set(j.key, 0);
        let succeeded = false;
        try {
          await transferFile(j, (absInFile) => {
            inflight.set(j.key, absInFile);
            emit(false);
          });
          succeeded = true;
        } catch (e) {
          if (e && e.aborted) throw e;
          if (errors.length < 100) errors.push(`${j.key}: ${e && e.message ? e.message : e}`);
          else errorsDropped += 1;
        } finally {
          inflight.delete(j.key);
          if (succeeded) {
            doneFilesBytes += j.size || 0;
            filesDone += 1;
            this._pushRecent(t, relName(j) || j.key);
          }
          emit(false);
        }
      }
    };
    await new Promise((resolve, reject) => {
      let stop = false;
      let failure;
      const schedule = () => {
        if (stop) { if (running === 0) reject(failure); return; }
        while (!stop && running < RELAY_FILE_CONCURRENCY && jobs.length) {
          const j = jobs.shift();
          running += 1;
          handle(j).then(
            () => {
              running -= 1;
              schedule();
            },
            (err) => {
              running -= 1;
              stop = true;
              failure = failure || err;
              gate.abort();
              schedule();
            },
          );
        }
        if (!stop && jobs.length === 0 && running === 0) {
          stop = true;
          emit(true);
          resolve();
        }
      };
      schedule();
    });
    if (errors.length) {
      const total = errors.length + errorsDropped;
      throw new Error(lang.t('treeErrors', { count: total, detail: errors[0] }));
    }
  }

  // 目录中继：走通用树引擎；readdir 自带文件属性（不再每文件多一次往返）、单目录列举超时
  async _relayTree(t, gate, connA, connB, sa, sb, srcRoot, dstRoot) {
    await this._runTree(
      t,
      gate,
      [{ key: srcRoot, isDir: true, size: 0, src: srcRoot, dst: dstRoot }],
      async (j) => {
        await connB.mkdirpRemote(j.dst);
        const listing = await withTimeout(connA.listDir(j.src), DIR_LIST_TIMEOUT, j.src);
        return transferEntries(listing.entries, { recursive: true }).map((e) => ({
          key: posixJoin(j.src, e.name),
          isDir: e.type === 'dir',
          size: e.size || 0,
          src: posixJoin(j.src, e.name),
          dst: posixJoin(j.dst, e.name),
        }));
      },
      async (j, report) => {
        await this._relayOneFile(t, gate, sa, sb, j.src, j.dst, j.size, report, connB);
      },
      (j) => (j.src.startsWith(srcRoot) ? j.src.slice(srcRoot.length).replace(/^\/+/, '') : j.src),
    );
  }

  pause(id) {
    const t = this.tasks.get(id);
    if (!t) return false;
    t._wantCancel = false;
    if (t.status === 'queued') {
      this.queue = this.queue.filter((x) => x !== id);
      t.status = 'paused';
      this.emit(t);
      return true;
    }
    if (t.status === 'running' && t._gate) {
      t._gate.abort();
    }
    return true;
  }

  cancel(id) {
    const t = this.tasks.get(id);
    if (!t) return false;
    t._wantCancel = true;
    if (['queued', 'paused', 'error'].includes(t.status)) {
      this.queue = this.queue.filter((x) => x !== id);
      t.status = 'canceled';
      const pending = this._cleanup(t).finally(() => {
        if (t._cleanupPromise === pending) t._cleanupPromise = null;
        this.emit(t);
      });
      t._cleanupPromise = pending;
      this.emit(t);
      return true;
    }
    if (t.status === 'running' && t._gate) {
      t._gate.abort();
    }
    return true;
  }

  // 续传/重试：reset=true 则从头来（不做远程删除——offset=0 时 'w' flag 会整文件覆盖，
  // 先删后传反而会在重传失败时丢掉目标端已有文件）
  resume(id, reset = false) {
    this.stateFile.assertWritable();
    const t = this.tasks.get(id);
    if (!t) return false;
    if (!canResume(t)) return false;
    if (t._cleaning || t._cleanupPromise || this.staging.journal.list().some((e) => e.taskId === id && e.disposition === 'cleanup')) return false;
    if (t.status === 'running') return true;
    if (reset) {
      t.transferred = 0;
      t._baseOffset = 0;
      t._restart = true;
      t.sourceVersion = undefined;
    }
    t.status = 'queued';
    t.speed = 0;
    t.error = '';
    t._wantCancel = false;
    if (!this.queue.includes(id)) this.queue.push(id);
    this.emit(t);
    this._schedule();
    return true;
  }

  async remove(id) {
    const t = this.tasks.get(id);
    if (!t) return false;
    if (t.status === 'running' || t._cleaning || this._retained(t)) return false;
    t._cleaning = true;
    try {
      if (t._cleanupPromise) await t._cleanupPromise;
      if (!await this._cleanup(t)) { this.emit(t); return false; }
      this.tasks.delete(id);
      this.queue = this.queue.filter((x) => x !== id);
      this.saveSoon();
      return true;
    } finally { t._cleaning = false; this._schedule(); }
  }

  async clearFinished() {
    let success = true;
    for (const [id, t] of [...this.tasks]) {
      if (['done', 'canceled'].includes(t.status) && !await this.remove(id)) success = false;
    }
    return success;
  }

  forgetLegacy(id) {
    const t = this.tasks.get(id);
    if (!t || ['running', 'queued'].includes(t.status) || t._cleaning || t._gate || t._cleanupPromise) return false;
    if (!t.stagedUploads?.length || this.staging.journal.list().some((e) => e.taskId === id)) return false;
    // This explicit action forgets old metadata only; no local or remote file is removed.
    this.tasks.delete(id);
    this.saveSoon();
    return true;
  }
}

function posixDir(p) {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(0, i) : '.';
}

const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

module.exports = { TransferManager, MAX_CONCURRENT_TASKS, pump, makeGate };
