// Deliberately CI-only: NSIS changes registered installation state even with /D.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { _electron } = require('playwright-core');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const previous = { version: '0.22.0', sha256: '80e3e4ccf059f2623846608773348daf1145cd1bc99e7d07ddcd6a43c0e0df88' };
async function hash(file) {
  const digest = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
async function waitForExit(executablePath) {
  // The installer must be able to replace the executable. A launcher can exit
  // before all of its helper processes have released the image.
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const check = executablePath + '.upgrade-check';
      await fs.promises.rename(executablePath, check);
      await fs.promises.rename(check, executablePath);
      return;
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error('An installed executable is still locked');
}

async function checkInstallUpgrade() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32') throw new Error('Installer checks run only in an isolated Windows GitHub Actions runner');
  const base = path.resolve(process.env.RUNNER_TEMP || os.tmpdir());
  const owned = fs.mkdtempSync(path.join(base, 'sc-install-upgrade-'));
  const installDirectory = path.join(owned, 'app'), userData = path.join(owned, 'userdata'), executablePath = path.join(installDirectory, 'ServerConsole.exe');
  const receipt = { version: require('../package.json').version, previous: previous.version, checks: [], installs: [], passed: false };
  const artifacts = path.join(root, 'test-artifacts', 'install-upgrade'); fs.mkdirSync(artifacts, { recursive: true });
  let application;
  try {
    const metadataResponse = await fetch('https://api.github.com/repos/Moguifeng-9119/server-console/releases/tags/v' + previous.version, { headers: { 'user-agent': 'ServerConsole-installer-ci' }, signal: AbortSignal.timeout(30000) });
    assert(metadataResponse.ok, 'Previous release metadata unavailable');
    const metadata = await metadataResponse.json(), asset = metadata.assets.find((item) => item.name === 'ServerConsole-Setup-' + previous.version + '.exe');
    assert(asset, 'Previous NSIS installer missing');
    const response = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(180000) }); assert(response.ok && response.body, 'Previous installer download failed');
    const previousInstaller = path.join(owned, 'previous.exe'); await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(previousInstaller));
    receipt.previousSha256 = await hash(previousInstaller);
    assert.equal(receipt.previousSha256, previous.sha256, 'Previous installer is different from the verified release');
    if (asset.digest) assert.equal(asset.digest, 'sha256:' + receipt.previousSha256, 'Previous installer digest mismatch');
    const install = async (file) => {
      const info = { name: path.basename(file), sha256: await hash(file), attempts: [] };
      receipt.installs.push(info);
      for (let attempt = 0; attempt < 3; attempt++) {
        const started = Date.now();
        try {
          await run(file, ['/S', '/currentuser', '/D=' + installDirectory], { windowsHide: true, timeout: 180000, cwd: owned });
          info.attempts.push({ code: 0, elapsed: Date.now() - started });
          break;
        } catch (error) {
          const detail = { code: error.code ?? null, signal: error.signal || null, killed: Boolean(error.killed),
            elapsed: Date.now() - started, stderr: String(error.stderr || '').slice(0, 1000), stdout: String(error.stdout || '').slice(0, 1000) };
          info.attempts.push(detail);
          if (attempt === 2 || !['EBUSY', 'ETXTBSY', 'EACCES', 32, 1618].includes(detail.code)) throw new Error(info.name + ' failed ' + JSON.stringify(detail));
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
      assert(fs.existsSync(executablePath), 'Installed executable missing');
    };
    const launch = async () => {
      const app = await _electron.launch({ executablePath, env: { ...process.env, SC_USER_DATA: userData }, timeout: 45000 });
      application = app;
      const page = await app.firstWindow(); await page.waitForFunction(() => typeof window.api?.getAppSettings === 'function'); return { app, page };
    };
    await install(previousInstaller); let running = await launch(); application = running.app;
    assert.equal(await application.evaluate(({ app }) => app.getVersion()), receipt.previous);
    await running.page.evaluate(async () => { localStorage.setItem('sc.lang', 'zh-CN'); localStorage.setItem('sc.opaque', '1'); await window.api.setAppSettings({ closeAction: 'exit' }); await window.api.setAppLanguage('zh-CN'); });
    await application.close(); application = null;
    await waitForExit(executablePath);
    fs.mkdirSync(userData, { recursive: true });
    const original = { closeAction: 'exit', language: 'zh-CN', updateAutoInstall: false, statusPage: { enabled: false, token: crypto.randomBytes(32).toString('hex'), port: 23143 }, migrationMarker: { retained: true } };
    fs.writeFileSync(path.join(userData, 'appsettings.json'), JSON.stringify(original));
    receipt.checks.push('Previous NSIS installed and launched in isolated directory');
    await install(path.join(root, 'release', 'ServerConsole-Setup-' + receipt.version + '.exe'));
    running = await launch(); application = running.app;
    assert.equal(await application.evaluate(({ app }) => app.getVersion()), receipt.version);
    const restored = await running.page.evaluate(() => window.api.getAppSettings()); assert.equal(restored.language, 'zh-CN'); assert.equal(restored.closeAction, 'exit');
    await running.page.waitForSelector('.sidebar-foot');
    assert.equal(await running.page.evaluate(() => document.documentElement.dataset.material), 'solid');
    receipt.checks.push('Upgrade respects the previous Reduce transparency setting');
    await running.page.evaluate(() => window.api.setAppLanguage('fr'));
    const persisted = JSON.parse(fs.readFileSync(path.join(userData, 'appsettings.json'), 'utf8'));
    assert.equal(persisted.language, 'fr'); assert.equal(persisted.updateAutoInstall, false); assert.deepEqual(persisted.statusPage, original.statusPage); assert.deepEqual(persisted.migrationMarker, original.migrationMarker);
    receipt.checks.push('Upgrade preserves settings; changing language retains update/status/extension fields');
    await application.close(); application = null; receipt.passed = true;
  } catch (error) {
    receipt.error = String(error.message || error); throw error;
  } finally {
    if (application) await application.close().catch(() => {});
    // Exact CI-owned targets only. Never clean an arbitrary app installation.
    assert(path.dirname(path.resolve(owned)) === base && path.basename(owned).startsWith('sc-install-upgrade-'));
    fs.writeFileSync(path.join(artifacts, 'checks.json'), JSON.stringify(receipt, null, 2));
    fs.rmSync(owned, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  process.stdout.write('Isolated Windows NSIS install/upgrade checks passed\n');
}
if (require.main === module) checkInstallUpgrade().catch((error) => { process.stderr.write(String(error.message || error) + '\n'); process.exitCode = 1; });
module.exports = { checkInstallUpgrade };
