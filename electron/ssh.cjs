const { Client } = require('ssh2');
const { StringDecoder } = require('node:string_decoder');
const lang = require('./lang.cjs');
const fs = require('node:fs');

// 一次 exec 取回 GPU / 进程 / 负载 / 内存，尽量少打扰服务器
const COLLECT_CMD = [
  'nvidia-smi --query-gpu=index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,fan.speed --format=csv,noheader,nounits 2>/dev/null',
  'echo __APPS__',
  'if nvidia-smi --query-compute-apps=gpu_uuid,pid,used_memory --format=csv,noheader,nounits 2>/dev/null; then echo __GPU_QUERY_OK__; else echo __GPU_QUERY_FAILED__; fi',
  'echo __SYS__',
  'cat /proc/loadavg; nproc; free -b',
  'echo __CPU__; head -n 1 /proc/stat',
  'echo __PS__',
  'ps -eo pid,user,pcpu,pmem,rss,stat,etime,args --no-headers',
].join('; ');

function num(v, fallback = 0) {
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : fallback;
}

// 传感器读数：[N/A]、空、非数字一律视为“无读数”(null)，绝不伪造为 0
function numOrNull(v) {
  const s = String(v).trim();
  if (s === '' || /n\/a|not\s*support|unsupported/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
const roundOrNull = (v) => {
  const n = numOrNull(v);
  return n == null ? null : Math.round(n);
};

// ===== SFTP 辅助（远程均为 POSIX 路径） =====
function posixJoin(dir, name) {
  if (!dir || dir === '.') return name;
  return dir.replace(/\/$/, '') + '/' + name;
}
function sftpType(mode) {
  const t = mode & 0o170000;
  if (t === 0o040000) return 'dir';
  if (t === 0o120000) return 'link';
  return 'file';
}
function rightsOf(mode) {
  const s = ['r', 'w', 'x'];
  let out = '';
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) out += mode & (0o400 >> (i * 3 + j)) ? s[j] : '-';
  return out;
}

function section(out, marker, next) {
  const start = out.indexOf(marker);
  if (start < 0) return '';
  const from = start + marker.length;
  const end = next ? out.indexOf(next, from) : out.length;
  return out.slice(from, end < 0 ? out.length : end);
}

const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function parseSnapshot(out, previousCpu = null) {
  const gpuRaw = section(out, '', '__APPS__').trim();
  const appRaw = section(out, '__APPS__', '__SYS__').trim();
  const sysRaw = section(out, '__SYS__', out.includes('__CPU__') ? '__CPU__' : '__PS__').trim();
  const psRaw = section(out, '__PS__').trim();

  // GPU：index,uuid,name,util,memUsed,memTotal,temp,power,fan
  const gpus = [];
  const uuidToIndex = new Map();
  for (const line of gpuRaw ? gpuRaw.split('\n') : []) {
    const f = line.split(',').map((x) => x.trim());
    if (f.length < 6) continue;
    const index = num(f[0]);
    uuidToIndex.set(f[1], index);
    gpus.push({
      index,
      uuid: f[1],
      name: f[2] || 'GPU',
      util: roundOrNull(f[3]) ?? 0,
      memUsed: roundOrNull(f[4]) ?? 0,
      memTotal: roundOrNull(f[5]) ?? 0,
      unavailableMetrics: ['util', 'memUsed', 'memTotal', 'temp', 'power', 'fan'].filter((_key, i) => numOrNull(f[i + 3]) == null),
      temp: roundOrNull(f[6]),
      power: roundOrNull(f[7]),
      fan: roundOrNull(f[8]),
      procs: [],
    });
  }

  // 进程 → 显卡映射
  const pidToGpu = new Map();
  for (const line of appRaw ? appRaw.split('\n') : []) {
    const f = line.split(',').map((x) => x.trim());
    if (f.length < 3) continue;
    const idx = uuidToIndex.get(f[0]);
    if (idx === undefined) continue;
    const pid = num(f[1]);
    const cards = pidToGpu.get(pid) || [];
    cards.push({ index: idx, memMb: num(f[2]) });
    pidToGpu.set(pid, cards);
  }
  for (const [pid, cards] of pidToGpu) {
    for (const info of cards) {
      const g = gpus.find((x) => x.index === info.index);
      if (g) g.procs.push({ pid, name: '', memMb: info.memMb });
    }
  }

  // 系统：loadavg / nproc / free -b
  const sysLines = sysRaw.split('\n').map((l) => l.trim());
  const load = (sysLines[0] || '0 0 0').split(/\s+/).slice(0, 3).map((x) => num(x));
  const cpuCores = num(sysLines[1], 1);
  const memLine = (sysLines.find((l) => l.startsWith('Mem:')) || '').split(/\s+/);
  const swapLine = (sysLines.find((l) => l.startsWith('Swap:')) || '').split(/\s+/);
  const toGb = (v) => Math.round((num(v) / 1024 ** 3) * 10) / 10;

  // 进程表：pid user pcpu pmem rss stat etime args...
  const processes = [];
  for (const line of psRaw ? psRaw.split('\n') : []) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = num(m[1]);
    processes.push({
      pid,
      user: m[2],
      cpu: num(m[3]),
      mem: num(m[4]),
      rssMb: Math.round(num(m[5]) / 1024),
      state: m[6].charAt(0),
      started: m[7],
      command: m[8],
      gpu: pidToGpu.has(pid) ? pidToGpu.get(pid)[0].index : null,
      gpuIndices: (pidToGpu.get(pid) || []).map((card) => card.index),
    });
  }

  // 补全 GPU 上进程的名字
  for (const g of gpus) {
    g.procs = g.procs.map((p) => {
      const hit = processes.find((x) => x.pid === p.pid);
      return { ...p, user: hit?.user, name: hit ? hit.command.split(/\s+/)[0].split('/').pop() : 'unknown' };
    });
  }

  const cpuFields = section(out, '__CPU__', '__PS__').trim().split(/\s+/);
  const cpuValues = cpuFields[0] === 'cpu' ? cpuFields.slice(1, 9).map(Number) : [];
  const cpuSample = cpuValues.length >= 4 && cpuValues.every(Number.isFinite)
    ? { total: cpuValues.reduce((a, b) => a + b, 0), idle: cpuValues[3] + (cpuValues[4] || 0) } : null;
  const totalDelta = cpuSample && previousCpu ? cpuSample.total - previousCpu.total : 0;
  const idleDelta = cpuSample && previousCpu ? cpuSample.idle - previousCpu.idle : 0;
  return {
    gpus,
    processes,
    gpuProcessesAvailable: appRaw.includes('__GPU_QUERY_OK__'),
    cpuCores,
    loadAvg: [load[0] || 0, load[1] || 0, load[2] || 0],
    cpuUsage: totalDelta > 0 && idleDelta >= 0 && idleDelta <= totalDelta
      ? Math.round((1 - idleDelta / totalDelta) * 100) : null,
    cpuSample,
    collectedAt: Date.now(),
    gpuError: undefined,
    memUsed: toGb(memLine[2]),
    memTotal: toGb(memLine[1]),
    swapUsed: toGb(swapLine[2]),
    swapTotal: toGb(swapLine[1]) || 0,
  };
}

class Connection {
  constructor(cfg) {
    this.cfg = cfg;
    this.client = null;
    this.pending = null;
    this.status = 'offline';
    this.generation = 0;
    this.error = '';
    this._hostKeyError = '';
    this._fails = 0; // 连续失败次数（指数退避）
    this._nextRetryAt = 0;
    this._cpuSample = null;
    this._attempt = 0;
  }

  // 退避窗口内跳过重连尝试，避免对宕机服务器每个采集周期都发起 10s 超时的连接
  isBackedOff() {
    return Date.now() < this._nextRetryAt;
  }

  authConfig() {
    return authOpts(this.cfg);
  }

  connect() {
    if (this.pending) return this.pending;
    if (this.client && this.status === 'online') return Promise.resolve();
    const attempt = ++this._attempt;
    const current = () => { if (this._attempt !== attempt) throw Object.assign(new Error('SSH connection attempt cancelled'), { staleConnection: true }); };
    const pending = (async () => {
      let ownedClient;
      try {
        /** @type {Record<string, any>} */
        const connectOpts = { host: this.cfg.host, port: this.cfg.port || 22, ...this.authConfig() };
        const verify = (cfg) => (hkey, cb) => {
          Promise.resolve().then(() => hostKeyCheck(cfg.host, cfg.port || 22, hkey))
            .then((ok) => {
              if (ok !== true) this._hostKeyError = lang.t('hostVerify');
              cb(ok === true && this._attempt === attempt);
            }, (error) => {
              this._hostKeyError = error?.message || lang.t('hostVerify');
              cb(false);
            });
        };
        this._hostKeyError = '';
        if (hostKeyCheck) connectOpts.hostVerifier = verify(this.cfg);
        // ProxyJump：先建立跳板机连接，再把目标连接隧道进其通道（forwardOut）
        if (this.cfg.proxyJump && jumpResolver) {
          const jump = await Promise.resolve()
            .then(() => jumpResolver(this.cfg))
            .catch((e) => {
              throw new Error(lang.t('jumpFailed', { detail: e.message }));
            });
          current();
          if (jump) {
            const jc = new Client();
            this._jumpClient = jc;
            jc.on('close', () => {
              if (this._jumpClient !== jc) return;
              // 跳板断开时一并断开目标，避免半挂连接
              try {
                if (this.client) this.client.end();
              } catch {
                /* noop */
              }
            });
            await new Promise((res, rej) => {
              jc.once('ready', res);
              jc.once('close', () => rej(new Error('SSH jump connection closed')));
              jc.on('error', (e) => rej(new Error(lang.t('jumpFailed', { detail: this._hostKeyError || e.message }))));
              jc.connect({ host: jump.host, port: jump.port || 22, ...authOpts(jump), ...(hostKeyCheck && { hostVerifier: verify(jump) }) });
            });
            current();
            connectOpts.sock = await new Promise((res, rej) =>
              jc.forwardOut('127.0.0.1', 0, this.cfg.host, this.cfg.port || 22, (e, s) => (e ? rej(e) : res(s))),
            );
            current();
          }
        }
        await new Promise((resolve, reject) => {
          const client = new Client();
          ownedClient = client;
          client
            .on('ready', () => {
              if (this.client !== client || this._attempt !== attempt) { client.end(); reject(Object.assign(new Error('Connection was replaced'), { staleConnection: true })); return; }
              this.generation++;
              this._cpuSample = null;
              this.status = 'online';
              this.error = '';
              this._fails = 0;
              this._nextRetryAt = 0;
              resolve();
            })
            .on('error', (err) => {
              if (this.client !== client) { reject(err); return; }
              // 指纹校验的拒绝原因比 ssh2 的通用报错更有用，替换之
              if (this._hostKeyError) {
                err.message = this._hostKeyError;
                this._hostKeyError = '';
              }
              this.status = /authentic/i.test(err.message) ? 'auth' : 'offline';
              this.error = err.message;
              this._fails += 1;
              this._nextRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(this._fails, 5));
              reject(err);
            })
            .on('close', () => {
              if (this.client !== client) { reject(Object.assign(new Error('SSH connection was replaced'), { staleConnection: true })); return; }
              this.generation++;
              this.status = 'offline';
              this.dispose();
              reject(new Error('SSH connection closed'));
            });
          // Cancelling an interactive challenge must never submit a saved password.
          client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
            const qs = prompts.map((p) => p.prompt || '');
            Promise.resolve()
              .then(() => (interactiveHandler ? interactiveHandler({ name: this.cfg.name || this.cfg.host || _name, prompts: qs }) : qs.map(() => this.cfg.password || '')))
              .then((answers) => finish(this.client === client && Array.isArray(answers) && answers.length === qs.length ? answers : []), () => finish([]));
          });
          this.client = client;
          client.connect(connectOpts);
        });
      } catch (e) {
        if (this._attempt === attempt && (!ownedClient || this.client === ownedClient || !this.client)) this.dispose();
        throw e;
      }
    })();
    this.pending = pending;
    const clear = () => { if (this.pending === pending) this.pending = null; };
    pending.then(clear, clear);
    return pending;
  }

  dispose() {
    this._sftpPending = null;
    this._cancelSftp?.();
    this._cancelSftp = null;
    if (this._sftp) {
      try {
        this._sftp.end();
      } catch {
        /* noop */
      }
      this._sftp = null;
    }
    if (this._jumpClient) {
      const jump = this._jumpClient; this._jumpClient = null;
      try {
        jump.end();
      } catch {
        /* noop */
      }
      this._jumpClient = null;
    }
    if (this.client) {
      const client = this.client; this.client = null;
      try {
        client.end();
      } catch {
        /* noop */
      }
      this.client = null;
    }
  }

  // Direct-transfer cleanup is owned by its task. Never sweep other live sessions on connect.

  close() {
    this._attempt++; this.pending = null;
    this.generation++;
    this.dispose();
    this.status = 'offline';
  }

  exec(cmd, timeout = 15000) {
    return this._execute(cmd, { timeout });
  }

  /** @param {string} cmd
   * @param {{ onLine?: (line: string) => void; onOutput?: (text: string) => void; onStream?: (stream: unknown) => void; signal?: AbortSignal; timeout?: number }=} opts
   */
  execStream(cmd, opts = {}) {
    return this._execute(cmd, { ...opts, streaming: true });
  }

  /** @param {string} cmd
   * @param {{ onLine?: (line: string) => void; onOutput?: (text: string) => void; onStream?: (stream: unknown) => void; signal?: AbortSignal; timeout?: number; streaming?: boolean }} opts
   */
  async _execute(cmd, { onLine, onOutput, onStream, signal: cancellation, timeout = 0, streaming = false }) {
    cancellation?.throwIfAborted();
    await this.connect();
    // Other channels may share this handshake. Cancel only this request.
    cancellation?.throwIfAborted();
    const generation = this.generation, client = this.client;
    const stale = () => this.generation !== generation || this.client !== client;
    const limit = streaming ? 256 * 1024 : 16 * 1024 * 1024;
    return new Promise((resolve, reject) => {
      let channel, settled = false, out = '', errOut = '', line = '', exitCode, exitSignal;
      const output = new StringDecoder('utf8'), diagnostics = new StringDecoder('utf8');
      const close = () => { try { channel?.close(); } catch { /* Channel is already gone. */ } };
      const abort = () => fail(new Error(lang.t('aborted')));
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cancellation?.removeEventListener('abort', abort);
        reject(stale() ? Object.assign(new Error('SSH connection was replaced'), { staleConnection: true }) : error);
        close();
      };
      const timer = timeout ? setTimeout(() => fail(new Error(lang.t('timeout'))), timeout) : null;
      cancellation?.addEventListener('abort', abort, { once: true });
      const append = (text, stderr = false) => {
        if (settled) return;
        if (stale()) return fail(new Error('Stale SSH result'));
        if (stderr) errOut += text;
        else out += text;
        if (out.length > limit || errOut.length > limit) {
          if (!streaming) return fail(new Error('SSH command output exceeds the limit'));
          if (out.length > limit * 2) out = out.slice(-limit);
          if (errOut.length > limit * 2) errOut = errOut.slice(-limit);
        }
        if (onOutput && text) {
          try { onOutput(text); } catch (error) { fail(error); return; }
        }
        if (!onLine || stderr || settled) return;
        const lines = (line + text).split('\n');
        line = lines.pop().slice(-limit);
        try { for (const row of lines) onLine(row.replace(/\r$/, '')); }
        catch (error) { fail(error); }
      };
      try {
        client.exec(cmd, (err, stream) => {
          if (err) return fail(err);
          channel = stream;
          stream.on('error', fail);
          stream.stderr?.on('error', fail);
          if (settled) return close();
          if (stale()) return fail(new Error('Stale SSH channel'));
          stream.on('exit', (code, signal) => { exitCode = code; exitSignal = signal; });
          stream.on('data', (chunk) => append(output.write(Buffer.from(chunk))));
          stream.stderr?.on('data', (chunk) => append(diagnostics.write(Buffer.from(chunk)), true));
          stream.on('close', (code, signal) => {
            if (settled) return;
            append(output.end()); append(diagnostics.end(), true);
            if (settled) return;
            try { if (onLine && line.trim()) onLine(line.replace(/\r$/, '')); }
            catch (error) { return fail(error); }
            settled = true;
            clearTimeout(timer);
            cancellation?.removeEventListener('abort', abort);
            resolve({ stdout: out.slice(-limit), stderr: errOut.slice(-limit), code: code ?? exitCode, signal: signal ?? exitSignal });
          });
          try { onStream?.(stream); } catch (error) { fail(error); }
        });
      } catch (error) { fail(error); }
    });
  }

  async collect() {
    const { stdout, stderr, code, signal } = await this.exec(COLLECT_CMD);
    if (signal || code !== 0) throw new Error(stderr || lang.t('commandFailed', { code: signal || code || '—', detail: 'collect' }));
    const parsed = parseSnapshot(stdout, this._cpuSample);
    this._cpuSample = parsed.cpuSample;
    const { cpuSample, ...snap } = parsed;
    if (!snap.gpus.length) {
      // 没有 nvidia-smi 或驱动异常时，不要当成整体失败
      snap.gpuError = /nvidia-smi/i.test(stdout) ? lang.t('gpuMissing') : undefined;
    }
    return snap;
  }

  async kill(pid, signal, expectedStartTicks = undefined) {
    if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0 || !['TERM', 'KILL'].includes(signal)) {
      return { ok: false, error: lang.t('invalidConfig', { detail: 'PID / signal' }) };
    }
    const flag = signal === 'KILL' ? '-9' : '-15';
    if (expectedStartTicks !== undefined && !/^[0-9]+$/.test(String(expectedStartTicks))) return { ok: false, error: 'Invalid process start identity' };
    const guard = expectedStartTicks === undefined ? '' : `current=$(sed 's/^.*) //' /proc/${Number(pid)}/stat 2>/dev/null | awk '{print $20}'); test -n "$current" && test "$current" = ${shq(expectedStartTicks)} || { printf 'Process identity changed or process exited' >&2; exit 125; }; `;
    const { stdout, stderr, code, signal: exitSignal } = await this.exec(`${guard}LC_ALL=C kill ${flag} ${Number(pid)}`, 8000);
    if (code !== 0 || exitSignal) {
      const error = /no such process/i.test(stderr) ? lang.t('processMissing')
        : /not permitted|permission denied/i.test(stderr) ? lang.t('permission')
        : code === undefined && !exitSignal ? lang.t('commandUnknown')
        : lang.t('commandFailed', { code: exitSignal || code, detail: stderr || stdout || '—' });
      return { ok: false, error, code, signal: exitSignal };
    }
    return { ok: true, stdout };
  }

  async restartService(name) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_@][A-Za-z0-9_.@:-]{0,254}$/.test(name)) {
      return { ok: false, error: lang.t('invalidConfig', { detail: 'systemd unit' }) };
    }
    const { stdout, stderr, code, signal } = await this.exec(`LC_ALL=C systemctl restart -- ${shq(name)}`, 20000);
    if (code !== 0 || signal) {
      return { ok: false, code, signal, error: code === undefined && !signal ? lang.t('commandUnknown')
        : lang.t('commandFailed', { code: signal || code, detail: stderr || stdout || '—' }) };
    }
    return { ok: true, stdout: stdout || stderr };
  }

  // ===== SFTP 文件管理 =====
  sftp() {
    if (this._sftp) return Promise.resolve(this._sftp);
    if (this._sftpPending) return this._sftpPending;
    const pending = this.connect().then(
      () =>
        new Promise((resolve, reject) => {
          const client = this.client, generation = this.generation;
          const stale = () => reject(Object.assign(new Error('SFTP connection was replaced'), { staleConnection: true }));
          if (!client || this._sftpPending !== pending) return stale();
          this._cancelSftp = stale;
          client.sftp((err, sftp) => {
            if (client !== this.client || generation !== this.generation || this._sftpPending !== pending) {
              try { sftp?.end(); } catch { /* Closing a disconnected channel is best effort. */ }
              return stale();
            }
            this._cancelSftp = null;
            if (err) return reject(err);
            this._sftp = sftp;
            sftp.on('close', () => {
              if (this._sftp === sftp) this._sftp = null;
            });
            resolve(sftp);
          });
        }),
    );
    this._sftpPending = pending;
    const clear = () => { if (this._sftpPending === pending) { this._sftpPending = null; this._cancelSftp = null; } };
    pending.then(clear, clear);
    return pending;
  }

  async homePath() {
    const sftp = await this.sftp();
    return new Promise((resolve, reject) => {
      sftp.realpath('.', (e, p) => (e ? reject(e) : resolve(p)));
    });
  }

  async listDir(dirPath) {
    const sftp = await this.sftp();
    const target = dirPath || '.';
    const items = await new Promise((resolve, reject) => {
      sftp.readdir(target, (e, list) => (e ? reject(e) : resolve(list || [])));
    });
    const entries = items.map((f) => {
      const mode = f.attrs.mode || 0o100644;
      return {
        name: f.filename,
        type: sftpType(mode),
        size: f.attrs.size || 0,
        mtime: (f.attrs.mtime || 0) * 1000,
        mode,
        rights: rightsOf(mode & 0o777),
        longname: f.longname || '',
        linkToDir: false,
      };
    });
    // 符号链接：解析其指向，指向目录则允许进入（有界并发，避免上千链接逐个串行往返）
    const links = entries.filter((e) => e.type === 'link');
    let linkIdx = 0;
    const resolveLink = async (e) => {
      try {
        const st = await new Promise((res, rej) =>
          sftp.stat(posixJoin(target, e.name), (er, r) => (er ? rej(er) : res(r))),
        );
        e.linkToDir = sftpType(st.mode) === 'dir';
      } catch {
        /* 悬空链接保持 link */
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(8, links.length) }, async () => {
        while (linkIdx < links.length) {
          const e = links[linkIdx++];
          await resolveLink(e);
        }
      }),
    );
    entries.sort((a, b) => {
      const ad = a.type === 'dir' || a.linkToDir;
      const bd = b.type === 'dir' || b.linkToDir;
      if (ad !== bd) return ad ? -1 : 1;
      return a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
    });
    let abs = target;
    try {
      abs = await new Promise((res, rej) => {
        sftp.realpath(target, (e, p) => (e ? rej(e) : res(p)));
      });
    } catch {
      /* 保留原值 */
    }
    return { path: abs, entries };
  }

  async statRemote(p) {
    const sftp = await this.sftp();
    const st = await new Promise((res, rej) => {
      sftp.stat(p, (e, r) => (e ? rej(e) : res(r)));
    });
    return { size: st.size, mode: st.mode, mtime: (st.mtime || 0) * 1000, type: sftpType(st.mode) };
  }

  async mkdirpRemote(p) {
    const sftp = await this.sftp();
    const isAbs = p.startsWith('/');
    const parts = p.split('/').filter(Boolean);
    let cur = isAbs ? '' : '.';
    for (const seg of parts) {
      cur = cur ? posixJoin(cur, seg) : isAbs ? '/' + seg : seg;
      await new Promise((resolve, reject) => sftp.mkdir(cur, (error) => {
        if (!error) return resolve();
        sftp.stat(cur, (statError, attrs) => {
          if (!statError && (attrs?.isDirectory?.() || sftpType(attrs?.mode) === 'dir')) resolve();
          else reject(error);
        });
      }));
    }
    return cur;
  }

  async renameRemote(from, to) {
    const sftp = await this.sftp();
    await new Promise((res, rej) => {
      sftp.rename(from, to, (e) => (e ? rej(e) : res()));
    });
    return true;
  }

  async removeRemote(target) {
    const sftp = await this.sftp();
    const lstat = (p) =>
      new Promise((res, rej) => {
        sftp.lstat(p, (e, r) => (e ? rej(e) : res(r)));
      });
    const rm = async (p) => {
      const st = await lstat(p);
      if (sftpType(st.mode) === 'dir') {
        const items = await new Promise((res, rej) => {
          sftp.readdir(p, (e, r) => (e ? rej(e) : res(r)));
        });
        for (const it of items) await rm(posixJoin(p, it.filename));
        await new Promise((res, rej) => {
          sftp.rmdir(p, (e) => (e ? rej(e) : res()));
        });
      } else {
        await new Promise((res, rej) => {
          sftp.unlink(p, (e) => (e ? rej(e) : res()));
        });
      }
    };
    await rm(target);
    return true;
  }
}

// 主机指纹校验器由主进程注入（依赖 electron 的 hostkeys 信任库），ssh.cjs 自身保持纯净可测试
let hostKeyCheck = null;
function setHostKeyChecker(fn) {
  hostKeyCheck = typeof fn === 'function' ? fn : null;
}

// 交互式认证（2FA/MFA 键盘提示）与跳板机凭据解析均由主进程注入
let interactiveHandler = null; // ({name, prompts}) => Promise<string[]>
function setInteractiveHandler(fn) {
  interactiveHandler = typeof fn === 'function' ? fn : null;
}
let jumpResolver = null; // (cfg) => {host,port,username,authType,password,keyPath,passphrase,agentPath} | null
function setJumpResolver(fn) {
  jumpResolver = typeof fn === 'function' ? fn : null;
}

// 由配置构造 ssh2 认证参数（目标连接与跳板机共用）
function authOpts(cfg) {
  const base = { username: cfg.username, readyTimeout: 10000, keepaliveInterval: 15000, tryKeyboard: true };
  if (cfg.compress) base.compress = true; // 慢链路可选：SSH 通道压缩
  if (cfg.authType === 'agent') {
    const agent =
      cfg.agentPath || process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined);
    if (!agent) throw new Error(lang.t('agentMissing'));
    return { ...base, agent };
  }
  if (cfg.keyPath && (!cfg.authType || cfg.authType === 'key')) {
    try {
      return { ...base, privateKey: fs.readFileSync(cfg.keyPath), passphrase: cfg.passphrase || undefined };
    } catch (e) {
      throw new Error(lang.t('keyRead', { detail: e.message }));
    }
  }
  return { ...base, password: cfg.password };
}

const { sameConnection } = require('./server-lifecycle.cjs');
class Pool {
  constructor() {
    this.conns = new Map();
  }

  get(cfg) {
    const cur = this.conns.get(cfg.id);
    if (cur) {
      if (!sameConnection(cur.cfg, cfg)) {
        cur.close();
      } else {
        cur.cfg = cfg;
        return cur;
      }
    }
    const conn = new Connection(cfg);
    this.conns.set(cfg.id, conn);
    return conn;
  }

  remove(id) {
    const c = this.conns.get(id);
    if (c) c.close();
    this.conns.delete(id);
  }

  statusOf(id) {
    const c = this.conns.get(id);
    return c ? { status: c.status, error: c.error } : { status: 'offline', error: '' };
  }
}

module.exports = { Pool, Connection, parseSnapshot, COLLECT_CMD, setHostKeyChecker, setInteractiveHandler, setJumpResolver };
