// Real packaged main process, sandboxed preload, renderer, scheduler, SFTP and
// SSH channels. Only the Linux responses and GPU samples are simulated.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { strict: assert } = require('node:assert');
const { _electron } = require('playwright-core');
const { createFakeSshd } = require('./fake-sshd.cjs');

const hostCount = 10, devices = 8, intervalMs = 200;
const hosts = [], stats = [], errors = [];
const hostName = (index) => 'Bench-' + String(index + 1).padStart(2, '0');
const root = path.resolve(__dirname, '..');
const file = path.join(root, 'test-artifacts/desktop-load.json');
const executablePath = path.resolve(process.env.SC_ELECTRON_PATH || path.join(root, 'release/win-unpacked/ServerConsole.exe'));
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function sensor(host) {
  const stat = { opened: [], samples: 0, ps: 0, system: 0 };
  stats.push(stat);
  const devicesCsv = () => Array.from({ length: devices }, (_, i) => {
    const util = (host * 17 + i * 7 + stat.samples) % 91;
    return [i, 'GPU-' + host + '-' + i, 'Simulated H100 ' + hostName(host), util, util * 700, 81920, 30 + Math.round(util / 3), util + 90, 35].join(', ');
  }).join('\n') + '\n';
  const processes = Array.from({ length: 200 }, (_, i) => [2000 + i, 'trainer', 4, 2, 1048576, 'S', '03:01', 'python training.py --step ' + i].join(' ')).join('\n');
  return (cmd, stream) => {
    stream.on('error', (error) => { if (!stream.destroyed) errors.push(String(error)); });
    const respond = (data) => { stream.write(data); stream.exit(0); stream.end(); return true; };
    if (cmd.includes('SMI:1')) return respond('SMI:1\nPY3:1\n');
    if (cmd.includes('__SC_OS__')) return respond('__SC_OS__\nLinux\n__SC_DF__\nfs blocks used free use mount\n/dev/sda 300000 100000 200000 33% /\n__SC_NET__\neth0: 1000 1 0 0 0 0 0 0 2000 1 0 0 0 0 0 0\n');
    if (cmd.includes('__CPU__')) {
      const n = ++stat.system;
      return respond('2.1 1.0 0.2 1/5 2020\n64\nMem: 68719476736 10737418240 57982058496 0 0 0\nSwap: 0 0 0\n__CPU__\ncpu ' + (100 + n * 100) + ' 0 100 ' + (1000 + n * 1000) + ' 0 0 0 0\n');
    }
    if (cmd.includes('__PS__')) {
      stat.ps++;
      return respond('GPU-' + host + '-0, 2000, 1024\n__GPU_QUERY_OK__\n__PS__\n' + processes + '\n');
    }
    const interval = cmd.match(/ -lms (\d+) /);
    if (interval) {
      const period = Number(interval[1]); stat.opened.push(period);
      const send = () => { if (!stream.destroyed && stream.writable) { stat.samples++; stream.write(devicesCsv()); } };
      send();
      const timer = setInterval(send, period); timer.unref();
      stream.once('close', () => clearInterval(timer));
      stream.once('end', () => { clearInterval(timer); stream.end(); });
      return true;
    }
    return respond(cmd.includes('--query-gpu=') ? devicesCsv() : '');
  };
}
async function waitTransfers(page, condition, timeoutMs) {
  const start = Date.now();
  for (;;) {
    const list = await page.evaluate(() => window.api.transferList());
    if (list.length === 2 && condition(list)) return;
    if (list.some((task) => task.status === 'error')) throw new Error('Upload failed: ' + JSON.stringify(list.map((t) => t.error)));
    if (Date.now() - start > timeoutMs) throw new Error('Transfer wait timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
async function run() {
  assert(fs.existsSync(executablePath), 'Build the native app first');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-electron-load-'));
  const credentials = { username: 'bench', password: crypto.randomBytes(24).toString('hex') };
  const hostKeyBuf = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
  const report = { at: new Date().toISOString(), version: require('../package.json').version, hostCount, devices, intervalMs,
    scope: 'Native Electron and loopback SSH, simulated Linux metrics, 200 processes/host, two concurrent SFTP uploads',
    environment: { os: os.platform(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model, threads: os.cpus().length,
      memoryGiB: Math.round(os.totalmem() / (1024 ** 3)) }, stats, errors, passed: false };
  let application, page;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    for (let i = 0; i < hostCount; i++) hosts.push(await createFakeSshd({ port: 0, root: path.join(tmp, String(i)), credentials, hostKeyBuf, onExec: sensor(i), allowShell: false }));
    const userData = path.join(tmp, 'user');
    fs.mkdirSync(userData);
    fs.writeFileSync(path.join(userData, 'appsettings.json'), JSON.stringify({ closeAction: 'exit', language: 'en', updateAutoInstall: false }));
    application = await _electron.launch({ executablePath, env: { ...process.env, SC_USER_DATA: userData }, timeout: 40000 });
    assert.equal(await application.evaluate(({ app }) => app.getVersion()), report.version);
    page = await application.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.waitForSelector('.nav');
    const endpoints = hosts.map((host, i) => ({ ...credentials, name: hostName(i), authType: 'password', host: '127.0.0.1', port: host.address().port }));
    const ids = await page.evaluate(async (endpoints) => {
      localStorage.setItem('sc.theme.user', 'light'); localStorage.setItem('sc.refreshMs', '200');
      const ids = [];
      for (const config of endpoints) {
        const result = await window.api.addServer(config);
        if (!result.ok) throw new Error(result.error);
        ids.push(result.server.id);
      }
      return ids;
    }, endpoints);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.nav-server').length === 10);
    await page.evaluate(() => {
      window.__samples = {};
      window.api.onSnapshot((s) => {
        if (s.lastLane !== 'gpu' || s.gpus.length !== 8 || s.status !== 'online') return;
        const info = window.__samples[s.id] ||= { frames: 0, count: 0 };
        info.frames++; info.count = s.processes.length;
      });
    });
    await page.waitForFunction(() => Object.values(window.__samples).filter((x) => x.frames >= 5 && x.count === 200).length === 10);
    assert(stats.every((item) => item.opened.includes(200)), 'Each host must actually open a 200 ms stream');
    const files = [0, 1].map((i) => path.join(tmp, 'input-' + i + '.bin'));
    const expected = files.map((name) => { const bytes = crypto.randomBytes(12 * 1024 * 1024); fs.writeFileSync(name, bytes); return hash(bytes); });
    await page.evaluate(async ({ ids, files }) => {
      await window.api.transferOptions({ limitBytes: 2 * 1024 * 1024, notifyDone: false, notifyFail: false });
      for (const [i, file] of files.entries()) {
        const response = await window.api.transferUpload(ids[i], [file], '/', 'loopback');
        if (!response.ok) throw new Error(response.error);
      }
    }, { ids, files });
    await waitTransfers(page, (list) => list.every((t) => t.status === 'running' && t.transferred > 0), 20000);
    report.environment.window = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    await application.evaluate(() => {
      const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks');
      globalThis.__benchLoop = monitorEventLoopDelay({ resolution: 10 }); globalThis.__benchLoop.enable();
    });
    const before = stats.map((s) => s.samples);
    const times = await page.evaluate(async () => {
      const results = [];
      const buttons = [...document.querySelectorAll('.nav-server')];
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const until = async (check) => {
        const deadline = performance.now() + 2000;
        while (!check()) { if (performance.now() > deadline) throw new Error('Server switch timed out'); await frame(); }
        await frame(); await frame();
      };
      for (let i = 0; i < 70; i++) {
        const index = (i * 7) % buttons.length;
        const name = 'Bench-' + String(index + 1).padStart(2, '0');
        const t = performance.now();
        buttons.find((node) => node.innerText.includes(name)).click();
        await until(() => document.querySelector('.topbar .title')?.innerText === name &&
          document.querySelector('.gpu-model-heading')?.innerText.includes(name) && document.querySelectorAll('.gpu-card').length === 8);
        if (i >= 10) results.push(performance.now() - t);
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      return results;
    });
    report.eventLoopP99Ms = await application.evaluate(() => {
      const delay = globalThis.__benchLoop; delay.disable(); delete globalThis.__benchLoop;
      return Math.round(delay.percentile(99) / 10000) / 100;
    });
    report.perHostDuringSwitch = stats.map((s, i) => s.samples - before[i]);
    report.duringSwitch = await page.evaluate(async () => (await window.api.transferList()).map(({ status, transferred }) => ({ status, transferred })));
    report.latencyMs = times.map((value) => Math.round(value * 10) / 10);
    const sorted = [...report.latencyMs].sort((a, b) => a - b);
    report.p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1]; report.maxMs = sorted.at(-1);
    await waitTransfers(page, (list) => list.every((t) => t.status === 'done'), 90000);
    report.transfers = await page.evaluate(async () => (await window.api.transferList()).map(({ status, transferred, size, error }) => ({ status, transferred, size, error })));
    assert(report.transfers.length === 2 && report.transfers.every((t) => t.status === 'done'), JSON.stringify(report.transfers));
    files.forEach((f, i) => assert.equal(hash(fs.readFileSync(path.join(tmp, String(i), path.basename(f)))), expected[i]));
    report.verifiedMiB = 24;
    assert(report.duringSwitch.every((task) => task.status === 'running'), 'Transfers must overlap the entire timed window');
    assert(report.perHostDuringSwitch.every((samples) => samples > 15), 'All hosts must supply sustained samples');
    assert.deepEqual(errors, []);
    assert(report.p95Ms <= 150 && report.eventLoopP99Ms <= 50, 'Initial native latency budget exceeded');
    report.passed = true;
    console.log('PASS native switches P95 ' + report.p95Ms + ' ms, loop P99 ' + report.eventLoopP99Ms + ' ms, 24 MiB verified');
  } catch (error) {
    report.error = String(error.message || error);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(path.dirname(file), 'desktop-load-failure.png') }).catch(() => {});
    throw error;
  } finally {
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    if (application) await application.close().catch(() => {});
    await Promise.all(hosts.map((host) => new Promise((resolve) => host.close(resolve))));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
