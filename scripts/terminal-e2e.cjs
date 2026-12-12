// Native packaged-app check: isolated userData, real preload IPC, loopback SSH and local shell.
// SC_ELECTRON_PATH must point to the CURRENT unpacked app executable, not the portable launcher wrapper.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const { _electron } = require('playwright-core');
const { createFakeSshd } = require('./fake-sshd.cjs');

async function within(promise, message, ms = 5000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]); }
  finally { clearTimeout(timer); }
}
const listen = (server) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
async function availablePort() { const server = net.createServer(); const port = await listen(server); await new Promise((resolve) => server.close(resolve)); return port; }
async function waitUntil(predicate, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!await predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function main() {
  const exe = process.env.SC_ELECTRON_PATH;
  assert(exe && fs.existsSync(exe), 'Set SC_ELECTRON_PATH to the newly built unpacked app executable (not its portable wrapper)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-term-e2e-'));
  const artifacts = path.resolve(process.env.SC_TERMINAL_ARTIFACTS || path.join(__dirname, '../test-artifacts/terminal'));
  fs.mkdirSync(artifacts, {recursive: true});
  let sshd, application, echo, tunnel;
  const echoSockets = new Set(), sizes = [];
  const checks = [], errors = [];
  const pass = (name) => { checks.push(name); console.log('PASS ' + name); };
  try {
    echo = net.createServer((socket) => { echoSockets.add(socket); socket.on('error', () => {}); socket.pipe(socket); socket.once('close', () => echoSockets.delete(socket)); });
    const remotePort = await listen(echo);
    sshd = await createFakeSshd({port: 0, root: path.join(tmp, 'srv'), credentials: {username: 'fixture', password: 'fixture'}, tcpPorts: [remotePort], onWindowChange: (info) => sizes.push(info),
      onExec: (cmd, stream) => {
        if (cmd !== 'fixture-short') return false;
        stream.write('stdout marker'); stream.stderr.write('stderr marker\n');
        stream.exit(7); stream.end(); return true;
      }});
    application = await _electron.launch({executablePath: path.resolve(exe), env: {...process.env, SC_USER_DATA: path.join(tmp, 'userdata')}, timeout: 30000});
    const version = await application.evaluate(({app}) => app.getVersion());
    assert.equal(version, JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'))).version, 'Packaged app must match current source version');
    pass('current packaged version launches');
    const iconAvailable = await application.evaluate(({ nativeImage }) => {
      const path = process.getBuiltinModule('node:path');
      return !nativeImage.createFromPath(path.join(process.resourcesPath, 'icons/icon.png')).isEmpty();
    });
    assert(iconAvailable, 'Packaged runtime icon must be available');
    pass('packaged runtime icon is available for the tray');
    const sourceRoot = path.resolve(__dirname, '..');
    const files = fs.readdirSync(path.join(sourceRoot, 'electron')).filter((name) => name.endsWith('.cjs')).map((name) => 'electron/' + name);
    files.push('dist/index.html', ...fs.readdirSync(path.join(sourceRoot, 'dist/assets')).map((name) => 'dist/assets/' + name));
    files.push(...fs.readdirSync(path.join(sourceRoot, 'src/i18n/locales')).map((name) => 'src/i18n/locales/' + name));
    const expected = files.map((file) => ({file, hash: crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceRoot, file))).digest('hex')}));
    const mismatches = await application.evaluate(({app}, expectedFiles) => {
      const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path'), crypto = process.getBuiltinModule('node:crypto');
      return expectedFiles.filter(({file, hash}) => crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), file))).digest('hex') !== hash).map(({file}) => file);
    }, expected);
    assert.deepEqual(mismatches, [], 'Packaged backend and production assets must match current source/build');
    pass('packaged code and assets match source SHA-256');
    let page = await application.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForSelector('.nav');
    await page.evaluate(() => { localStorage.setItem('sc.lang', 'zh-CN'); localStorage.setItem('sc.theme.user', 'light'); });
    // Install before reload so StateProvider's timers belong to the controlled clock.
    await page.clock.install();
    await page.reload();
    await page.waitForSelector('.nav');
    assert.equal(await page.evaluate(() => typeof window.api?.addServer), 'function');
    pass('sandboxed preload bridge available');
    await page.getByRole('button', {name: '服务器', exact: true}).first().click();
    await page.getByPlaceholder('dgx-01').fill('e2e-test');
    await page.getByPlaceholder('10.20.1.11').fill('127.0.0.1');
    await page.locator('input[type="number"]').fill(String(sshd.address().port));
    await page.getByPlaceholder('root').fill('fixture');
    await page.locator('input[type="password"]').first().fill('fixture');
    await page.getByRole('button', {name: '添加', exact: true}).click();
    await waitUntil(() => page.evaluate(async () => (await window.api.listServers()).some((server) => server.name === 'e2e-test')), 'Added server did not appear', 20000);
    await page.locator('[role=dialog]').getByRole('button', {name: '关闭', exact: true}).click();
    const storage = await page.evaluate(() => window.api.storeInfo());
    const persisted = JSON.parse(fs.readFileSync(path.join(tmp, 'userdata', 'servers.json'), 'utf8'));
    if (storage.encryptionAvailable) {
      const roundTrip = await application.evaluate(({safeStorage}) => {
        const value = 'native-encryption-fixture'; const cipher = safeStorage.encryptString(value);
        return safeStorage.decryptString(cipher) === value && !cipher.includes(Buffer.from(value));
      });
      assert(roundTrip); assert(persisted.servers[0].password.startsWith('enc:'));
      pass((process.platform === 'win32' ? 'Windows DPAPI' : process.platform === 'darwin' ? 'Playwright MockKeychain safeStorage' : 'available safeStorage') + ' encryption round-trip and encrypted credential record');
    } else {
      assert.equal(persisted.servers[0].password, '');
      pass('unavailable OS encryption keeps credentials session-only');
    }
    const writeBlock = path.join(tmp, 'userdata', 'servers.json.tmp');
    fs.mkdirSync(writeBlock);
    try {
      const result = await page.evaluate(async (port) => {
        const before = await window.api.listServers();
        const added = await window.api.addServer({name: 'write-failure', host: '127.0.0.1', port, username: 'fixture', authType: 'password', password: 'fixture'});
        const updated = await window.api.updateServer({id: before[0].id, name: 'write-failure'});
        let removeFailed = false;
        try { await window.api.removeServer(before[0].id); } catch { removeFailed = true; }
        return {before, after: await window.api.listServers(), addFailed: added.ok === false, updateFailed: updated.ok === false, removeFailed};
      }, sshd.address().port);
      assert(result.addFailed && result.updateFailed && result.removeFailed);
      assert.deepEqual(result.after, result.before);
      pass('failed config writes preserve the in-memory server list');
    } finally { fs.rmdirSync(writeBlock); }
    const secondServer = await page.evaluate((port) => window.api.addServer({name: 'e2e-second', host: '127.0.0.1', port, username: 'fixture', authType: 'password', password: 'fixture'}), sshd.address().port);
    assert(secondServer.ok);
    await page.reload(); await page.waitForSelector('.nav');
    await page.evaluate(() => { window.__sessionEvents = []; window.api.onTerminalSessions((list) => window.__sessionEvents.push(list)); });
    await page.locator('.nav-server').filter({hasText: 'e2e-test'}).click();
    await page.waitForFunction(() => !!document.querySelector('.tabs'));
    await page.getByRole('button', {name: '终端', exact: true}).click();
    const dump = () => page.evaluate(() => window.__scTerm?.dump() || '');
    await page.waitForFunction(() => window.__scTerm?.dump().includes('fake-shell ready'), undefined, {timeout: 30000});
    pass('SSH shell opens through native IPC');
    await page.locator('.xterm:visible .xterm-helper-textarea').focus();
    // The expected result never occurs literally in the typed command, so echoed input cannot pass.
    const command = process.platform === 'win32' ? "echo ('sc-' + 'e2e-' + 'marker')" : "printf 'sc-%s-%s\\n' e2e marker";
    await page.keyboard.type(command, {delay: 10});
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__scTerm?.dump().split(/\r?\n/).some((line) => line.trim() === 'sc-e2e-marker'), undefined, {timeout: 30000});
    pass('typed command executes and returns computed output');
    const renamed = await page.evaluate(async () => {
      const saved = (await window.api.listServers()).find((server) => server.name === 'e2e-test');
      const previous = await window.api.terminalList();
      const edited = await window.api.updateServer({ id: saved.id, name: 'e2e-renamed', group: 'lab' });
      const tested = await window.api.testServer({ id: saved.id, password: '' });
      await window.api.updateServer({ id: saved.id, name: 'e2e-test', group: '' });
      return { previous, current: await window.api.terminalList(), tested, edited };
    });
    assert(renamed.edited.ok && renamed.tested.ok, JSON.stringify(renamed));
    assert.deepEqual(renamed.current, renamed.previous);
    assert(renamed.previous.length > 0);
    pass('renaming and retesting a saved endpoint preserves the active shell');
    fs.writeFileSync(path.join(artifacts, 'terminal.txt'), await dump());
    await page.screenshot({path: path.join(artifacts, 'terminal.png')});
    await page.getByRole('button', {name: /^进程（/}).click();
    await page.getByRole('button', {name: '终端', exact: true}).click();
    assert((await dump()).includes('sc-e2e-marker'));
    pass('terminal content survives tab switch');
    await page.locator('.term-chip.add').click();
    await page.waitForFunction(() => document.querySelectorAll('.term-chip:not(.add)').length === 2);
    await waitUntil(() => page.evaluate(async () => (await window.api.terminalList()).length === 2), 'Second SSH session did not open');
    pass('two native SSH sessions coexist');
    const ids = await page.evaluate(async () => (await window.api.terminalList()).map((s) => s.termId));
    const dumpId = (id) => page.evaluate((id) => window.__scTerms?.[id]?.dump() || '', id);
    await page.waitForFunction((id) => window.__scTerms?.[id]?.dump().includes('fake-shell ready'), ids[1]);
    await page.evaluate(() => { window.__originalTermNodes = [...document.querySelectorAll('.term-host')]; });
    await page.locator('.term:visible .term-chip-select').first().click();
    assert((await dumpId(ids[0])).includes('sc-e2e-marker'));
    await page.evaluate(({id, command}) => window.api.terminalWrite(id, command + '\r'), {
      id: ids[0], command: process.platform === 'win32' ? "$scSessionToken = ('alpha' + '-one')" : "scSessionToken=alpha-one"
    });
    await page.locator('.term:visible .term-chip-select').nth(1).click();
    await page.evaluate(({id, command}) => window.api.terminalWrite(id, command + '\r'), {
      id: ids[0], command: process.platform === 'win32' ? "1..45 | ForEach-Object { Write-Output ('bg-' + $_); Start-Sleep -Milliseconds 15 }" : "i=1; while [ $i -le 45 ]; do printf 'bg-%s\\n' $i; i=$((i+1)); sleep 0.015; done"
    });
    await page.waitForFunction((id) => window.__scTerms?.[id]?.dump().split(/\r?\n/).some((line) => line.trim() === 'bg-45'), ids[0], {timeout: 30000});
    await page.locator('.term:visible .term-chip-select').first().click();
    const background = await dumpId(ids[0]);
    fs.writeFileSync(path.join(artifacts, 'background-output.txt'), background);
    for (let i = 1; i <= 45; i++) assert.equal(background.split(/\r?\n/).filter((line) => line.trim() === 'bg-' + i).length, 1);
    assert(await page.evaluate(() => window.__originalTermNodes.every((node) => node.isConnected && document.querySelector(`[data-term-id="${node.dataset.termId}"]`) === node)));
    pass('session switches retain xterm DOM, scrollback and 45 background output lines exactly once');
    await page.locator('.nav-server').filter({hasText: 'e2e-second'}).click();
    assert.equal(await page.locator('.topbar .title').innerText(), 'e2e-second');
    await page.getByRole('button', {name: '终端', exact: true}).click();
    await waitUntil(() => page.evaluate(async (serverId) => (await window.api.terminalList()).some((s) => s.serverId === serverId), secondServer.server.id), 'Second server SSH session did not open');
    const secondSession = await page.evaluate(async (serverId) => (await window.api.terminalList()).find((s) => s.serverId === serverId), secondServer.server.id);
    await page.waitForFunction((id) => window.__scTerms?.[id]?.dump().includes('fake-shell ready'), secondSession.termId);
    await page.locator('.nav-server').filter({hasText: 'e2e-test'}).click();
    assert.equal(await page.locator('.tabs button.on').innerText(), '终端');
    await page.locator('.nav > button').first().click();
    await page.locator('.nav-server').filter({hasText: 'e2e-test'}).click();
    assert((await dumpId(ids[0])).includes('sc-e2e-marker'));
    const retainedSessions = await page.evaluate(() => window.api.terminalList());
    fs.writeFileSync(path.join(artifacts, 'session-navigation.json'), JSON.stringify({expected: [...ids, secondSession.termId], actual: retainedSessions, events: await page.evaluate(() => window.__sessionEvents)}, null, 2));
    assert.deepEqual(retainedSessions.map((s) => s.termId).sort(), [...ids, secondSession.termId].sort());
    assert(await page.evaluate(() => window.__originalTermNodes.every((node) => node.isConnected)));
    await page.evaluate(({id, command}) => window.api.terminalWrite(id, command + '\r'), {
      id: ids[0], command: process.platform === 'win32' ? 'Write-Output $scSessionToken' : 'printf "%s\\n" "$scSessionToken"'
    });
    await page.waitForFunction((id) => window.__scTerms?.[id]?.dump().split(/\r?\n/).some((line) => line.trim() === 'alpha-one'), ids[0]);
    pass('server and overview navigation preserves selected terminal, shell variables and session IDs');
    await page.locator('.term:visible .term-chip-select').nth(1).click();
    await page.locator('.term:visible .term-chip:not(.add)').nth(1).locator('.term-chip-x').last().click();
    await page.waitForFunction(() => document.querySelectorAll('.term:not([style*="none"]) .term-chip:not(.add)').length === 1);
    assert.equal(await page.locator('.term:visible .term-chip-select').getAttribute('aria-pressed'), 'true');
    pass('closing the selected session activates the remaining terminal');
    await page.reload(); await page.waitForSelector('.nav');
    try { await page.waitForFunction((id) => window.__scTerms?.[id]?.dump().includes('alpha-one'), ids[0]); }
    catch (error) { fs.writeFileSync(path.join(artifacts, 'reload-failure.json'), JSON.stringify(await page.evaluate(async () => ({ view: localStorage.getItem('sc.view'), sessions: await window.api.terminalList(), terms: Object.fromEntries(Object.entries(window.__scTerms || {}).map(([id, term]) => [id, term.dump()])), errors: [...document.querySelectorAll('.term-error')].map((node) => node.textContent) })), null, 2)); throw error; }
    const replayed = await dumpId(ids[0]);
    assert.equal(replayed.split(/\r?\n/).filter((line) => line.trim() === 'sc-e2e-marker').length, 1);
    assert.equal(replayed.split(/\r?\n/).filter((line) => line.trim() === 'bg-45').length, 1);
    pass('renderer reload restores already displayed terminal history without duplication');
    await page.evaluate((id) => window.api.removeServer(id), secondServer.server.id);
    assert(!(await page.evaluate(() => window.api.terminalList())).some((s) => s.serverId === secondServer.server.id));
    pass('removing a server closes its SSH terminal sessions');
    const termId = await page.evaluate(async () => (await window.api.terminalList())[0].termId);
    await page.evaluate(({termId}) => window.api.terminalResize(termId, 123, 37), {termId});
    await waitUntil(() => sizes.some((size) => size.cols === 123 && size.rows === 37), 'SSH server did not receive terminal resize');
    pass('terminal resize reaches the SSH server');
    const server = await page.evaluate(async () => (await window.api.listServers())[0]);
    const localPort = await availablePort();
    const added = await page.evaluate((rule) => window.api.forwardingsUpsert(rule), {serverId: server.id, localPort, remoteHost: '127.0.0.1', remotePort, enabled: true});
    assert(added.ok, added.error); const forwardingId = added.data;
    tunnel = net.connect(localPort, '127.0.0.1');
    await within(new Promise((resolve, reject) => { tunnel.once('connect', resolve); tunnel.once('error', reject); }), 'Local forwarding connection failed');
    const payload = Buffer.from('forwarding-' + crypto.randomUUID());
    const response = new Promise((resolve, reject) => {
      let bytes = Buffer.alloc(0);
      tunnel.on('data', (chunk) => { bytes = Buffer.concat([bytes, chunk]); if (bytes.length >= payload.length) resolve(bytes); });
      tunnel.once('error', reject);
    });
    tunnel.write(payload); assert((await within(response, 'SSH forwarding echo failed')).equals(payload));
    pass('native local forwarding carries exact bytes through SSH');
    const tunnelClosed = new Promise((resolve) => tunnel.once('close', resolve));
    const stopped = await within(page.evaluate((id) => window.api.forwardingsStop(id), forwardingId), 'Stopping active forwarding hung');
    assert(stopped.ok, stopped.error); await within(tunnelClosed, 'Active tunnel did not close');
    assert.equal(stopped.data, true);
    const inactive = (await page.evaluate(() => window.api.forwardingsList())).find((rule) => rule.id === forwardingId);
    assert.equal(inactive.status, 'stopped'); assert.equal(inactive.enabled, false);
    const removed = await page.evaluate((id) => window.api.forwardingsRemove(id), forwardingId);
    assert(removed.ok, removed.error);
    assert(!(await page.evaluate(() => window.api.forwardingsList())).some((rule) => rule.id === forwardingId));
    pass('stop closes active forwarding and remove clears the rule');
    const snippets = [{ id: 'fixture-command', name: 'Fixture', cmd: 'echo fixture' }];
    const saved = await within(page.evaluate(async (items) => {
      let notify;
      const changed = new Promise((resolve) => { notify = resolve; });
      const unsubscribe = window.api.onSnippetsChanged(notify);
      try {
        await window.api.snippetsSet(items);
        return await changed;
      } finally { unsubscribe(); }
    }, snippets), 'No saved command event');
    assert.deepEqual(saved, snippets);
    await assert.rejects(page.evaluate(() => window.api.snippetsSet([{ id: 'oops', name: ' ', cmd: 'echo invalid' }])));
    assert.deepEqual(await page.evaluate(() => window.api.snippetsList()), snippets);
    await page.evaluate(() => window.api.snippetsSet([]));
    assert.deepEqual(await page.evaluate(() => window.api.snippetsList()), []);
    pass('command snippets publish committed changes, reject incomplete rows and allow explicit clearing');
    const result = await within(page.evaluate(async (id) => {
      const client = window.api;
      const quick = await client.exec(id, 'fixture-short');
      const events = [];
      const off = client.onParallelData(event => events.push(event));
      let unsubscribe;
      const done = new Promise(resolve => { unsubscribe = client.onParallelDone(resolve); });
      const start = await client.parallelRun([id], 'fixture-short');
      if (!start.ok) throw new Error(start.error);
      const end = await done;
      off(); unsubscribe();
      const current = await client.parallelCurrent();
      const history = await client.cmdHistoryList('fixture-short');
      const cleared = await client.parallelClear(start.data);
      return { quick, events, end, current, history, cleared, after: await client.parallelCurrent() };
    }, server.id), 'Parallel SSH command did not finish');
    assert.equal(result.quick.ok, false); assert.equal(result.quick.data.code, 7);
    assert.equal(result.quick.data.stdout, 'stdout marker'); assert.equal(result.quick.data.stderr, 'stderr marker\n');
    assert.equal(result.events.map(e => e.text).join(''), 'stdout markerstderr marker\n');
    assert(result.events.at(-1).done); assert.equal(result.events.at(-1).code, 7);
    assert.equal(result.current.status, 'failed'); assert.equal(result.current.runId, result.end.runId);
    assert.equal(result.current.rows[0].text, 'stdout markerstderr marker\n');
    assert.equal(result.history.data[0].ok, false); assert(result.cleared); assert.equal(result.after, null);
    pass('short SSH commands preserve both streams and report a nonzero exit in quick actions, parallel results and history');
    // Main-process collection persists independently of renderer timers.
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    const history = {'native-fixture': [{at: Date.now() - 10000, value: 42}, {at: Date.now() - 5000, value: 42}, {at: Date.now(), value: null}]};
    await page.evaluate((map) => window.api.historySave(map), history);
    assert.deepEqual((await page.evaluate(() => window.api.historyLoad()))['native-fixture'], history['native-fixture']);
    const recorded = await page.evaluate((id) => window.api.historyQuery({serverId: id, device: 'all', metric: 'util', rangeMs: 1800000}), server.id);
    assert(recorded.points.length <= 1000); assert(recorded.devices.some((d) => d.device === 'all'));
    pass('main-process SQLite history query records monitored hosts independently');
    pass('native history persistence retains steady samples and gaps');
    await page.evaluate(() => window.api.securitySet({tofu: false}));
    const trusted = await page.evaluate(() => window.api.hostKeysList());
    assert(trusted.some((entry) => entry.host === '127.0.0.1' && entry.port === sshd.address().port));
    await page.screenshot({path: path.join(artifacts, 'multi.png')});
    await application.close(); application = null;
    application = await _electron.launch({executablePath: path.resolve(exe), env: {...process.env, SC_USER_DATA: path.join(tmp, 'userdata')}, timeout: 30000});
    page = await application.firstWindow(); page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.install(); await page.reload();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.waitForSelector('.nav');
    const restored = await page.evaluate(() => window.api.listServers());
    assert.equal(restored[0].id, server.id); assert.equal(restored[0].hasPassword, storage.encryptionAvailable);
    if (!storage.encryptionAvailable) {
      const updated = await page.evaluate((id) => window.api.updateServer({id, password: 'fixture'}), server.id); assert(updated.ok, updated.error);
    }
    const reopened = await page.evaluate((id) => window.api.terminalOpen(id, 100, 30), server.id);
    assert(reopened.ok, reopened.error);
    pass('restart restores configurations and credential policy with authenticated SSH');
    assert.equal((await page.evaluate(() => window.api.securityGet())).tofu, false);
    assert.deepEqual(await page.evaluate(() => window.api.hostKeysList()), trusted);
    assert.deepEqual((await page.evaluate(() => window.api.historyLoad()))['native-fixture'], history['native-fixture']);
    pass('restart preserves host trust, TOFU settings and timestamped history');
    assert.deepEqual(errors, []); pass('no uncaught renderer errors');
    fs.writeFileSync(path.join(artifacts, 'checks.json'), JSON.stringify({at: new Date().toISOString(), platform: process.platform, arch: process.arch, version, storage, encryptionEvidence: process.platform === 'darwin' ? 'Playwright MockKeychain; real Keychain not verified' : process.platform === 'win32' ? 'native Windows DPAPI' : storage.encryptionAvailable ? 'available safeStorage backend' : 'session-only; real secret-service not verified', historyTimersPaused: true, executablePath: path.resolve(exe), scope: 'Native Electron package + real IPC + authenticated loopback SSH + local shell/forwarding, storage policy and restart; simulated GPU metrics.', checks}, null, 2) + '\n');
    console.log(checks.length + ' native terminal checks passed; artifacts: ' + artifacts);
  } finally {
    try { if (application) await application.close(); }
    finally {
      tunnel?.destroy(); for (const socket of echoSockets) socket.destroy();
      if (sshd) await new Promise((resolve) => sshd.close(resolve));
      if (echo) await new Promise((resolve) => echo.close(resolve));
      if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('sc-term-e2e-')) fs.rmSync(tmp, {recursive: true, force: true});
    }
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
