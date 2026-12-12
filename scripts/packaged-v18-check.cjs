// Packaged v0.18 acceptance: real sandboxed IPC against an isolated loopback SSH fixture.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { createHeadlessMonitor } = require('./headless-monitor.cjs');
const { createFakeSshd } = require('./fake-sshd.cjs');
const root = path.resolve(__dirname, '..');
const executablePath = path.resolve(process.env.SC_ELECTRON_PATH || path.join(root, 'release/win-unpacked/ServerConsole.exe'));
const artifacts = path.join(root, 'test-artifacts/packaged-v18');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function within(promise, timeout = 20000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Acceptance check timed out')), timeout); })]); }
  finally { clearTimeout(timer); }
}
const listen = (server) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
async function availablePort() { const server = net.createServer(); const port = await listen(server); await new Promise((resolve) => server.close(resolve)); return port; }
async function main() {
  assert(fs.existsSync(executablePath), 'Current unpacked app executable is missing');
  fs.mkdirSync(artifacts, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-packaged-v18-'));
  const userData = path.join(temporary, 'userdata'), sshRoot = path.join(temporary, 'remote');
  fs.mkdirSync(userData); fs.mkdirSync(sshRoot);
  fs.writeFileSync(path.join(userData, 'appsettings.json'), JSON.stringify({ closeAction: 'exit', language: 'en', updateAutoInstall: false, statusPage: { enabled: false, token: 'isolated-fixture-token', port: 0 }, acceptanceMarker: 'isolated' }));
  const checks = [], rendererErrors = [], sockets = new Set();
  let application, sshd, echo, page, serverId, collector;
  const report = { at: new Date().toISOString(), executablePath, sourceVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version, packagedVersion: '', checks, rendererErrors, cleanup: false,
    scope: 'Native packaged Electron, sandboxed preload, real IPC, authenticated loopback SSH/SFTP, SQLite and localhost forwarding. GPU values are simulated; 200ms checks configuration acceptance, not a native GPU stream rate.' };
  const check = async (name, operation) => {
    try { const evidence = await within(operation()); checks.push({ name, passed: true, evidence }); console.log('PASS ' + name); }
    catch (error) { checks.push({ name, passed: false, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
  };
  try {
    echo = net.createServer((socket) => { sockets.add(socket); socket.on('error', () => {}); socket.pipe(socket); socket.once('close', () => sockets.delete(socket)); });
    const remotePort = await listen(echo);
    const token = crypto.randomBytes(32).toString('hex');
    collector = await createHeadlessMonitor({
      config: { port: 0, servers: [{ alias: 'lab', id: 'lab' }], rules: [{ id: 'warm', serverId: 'lab', metric: 'temperature', threshold: 70, recovery: 65, durationSeconds: 0 }] },
      token, directory: path.join(temporary, 'collector'),
      collect: async () => ({ gpus: [{ index: 0, uuid: 'gpu-fixture', name: 'Collector GPU', util: 51, memUsed: 512, memTotal: 8192, temp: 79 }],
        system: '1.0 0 0\n4\nMem: 2147483648 1073741824\n__CPU__\ncpu 1 0 1 8' }),
    });
    const collectorPort = collector.server.address().port;
    let schedulerMarker = '', submissions = 0, cancellations = 0;
    const onExec = (command, stream) => {
      let output;
      if (command.includes('sbatch --parsable')) {
        schedulerMarker = /#SBATCH --comment=(sc-[a-f0-9-]+)/.exec(command)?.[1];
        submissions++;
        output = '__SC_SUBMIT__fixture|2026-09-10T10:10:10\n781;test\n\n__SC_RC__0\n';
      } else if (command.includes('squeue --local --noheader')) {
        output = '__SC_USER__fixture\n' + (cancellations ? '' : '781|fixture|PENDING|2026-09-10T10:10:10|sample|' + schedulerMarker + '\n');
      } else if (command.includes('scancel --user="$owner" 781')) {
        cancellations++; output = '';
      } else if (command.includes('sacct --local')) {
        output = '__SC_USER__fixture\n781|fixture|CANCELLED|2026-09-10T10:10:10|sample|0:15|' + schedulerMarker + '\n';
      } else return false;
      if (output) stream.write(output);
      stream.exit(0); stream.end(); return true;
    };
    sshd = await createFakeSshd({ port: 0, root: sshRoot, credentials: { username: 'fixture', password: 'fixture' }, tcpPorts: [remotePort, collectorPort], onExec });
    fs.writeFileSync(path.join(sshRoot, 'editable.txt'), 'initial text\n');
    fs.writeFileSync(path.join(sshRoot, 'vision.yaml'), 'trainer:\n  steps: 12000\n');
    fs.writeFileSync(path.join(sshRoot, 'events.log'), 'progress\n'.repeat(60000) + 'training complete\n');
    const broken = '{"tasks":[{"command":"private-fixture"';
    fs.writeFileSync(path.join(userData, 'workbench.json'), broken);
    application = await _electron.launch({ executablePath, env: { ...process.env, SC_USER_DATA: userData }, timeout: 30000 });
    report.packagedVersion = await application.evaluate(({ app }) => app.getVersion());
    await check('current package version and source identity', async () => {
      assert.equal(report.packagedVersion, report.sourceVersion);
      const names = ['electron/ipc.cjs', 'electron/store.cjs', 'electron/profile-key.cjs', 'electron/workbench-items.cjs', 'electron/preload.cjs', 'electron/main.cjs', 'electron/workbench.cjs', 'electron/state-file.cjs', 'electron/productivity.cjs', 'electron/text-editor.cjs', 'electron/text-reader.cjs', 'electron/task-queue.cjs', 'electron/slurm.cjs', 'electron/history-db.cjs', 'electron/history-worker.cjs', 'electron/devsync.cjs', 'electron/ssh.cjs', 'electron/log-parser-worker.cjs', 'electron/configuration-transaction.cjs', 'electron/monitoring/scheduler.cjs', 'electron/research-db.cjs', 'electron/reproducibility.cjs', 'electron/mlflow.cjs', 'electron/ssh-http.cjs', 'electron/monitoring/gpu-processes.cjs', 'electron/sqlite-migration.cjs', 'electron/monitoring/sources.cjs', 'electron/monitoring/collector-protocol.cjs', 'electron/notification-db.cjs', 'electron/notification-service.cjs', 'electron/webhook.cjs', 'electron/generated/schema.js', 'electron/generated/training-parser.js'];
      const expected = names.map((file) => ({ file, hash: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') }));
      const mismatches = await application.evaluate(({ app }, files) => {
        const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path'), crypto = process.getBuiltinModule('node:crypto');
        return files.filter(({ file, hash }) => crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), file))).digest('hex') !== hash).map(({ file }) => file);
      }, expected);
      assert.deepEqual(mismatches, [], 'Package contains backend source that differs from the checkout');
      return { version: report.packagedVersion, backendFilesMatched: names.length };
    });
    await application.evaluate(({ shell }) => { globalThis.__scAcceptanceOpenedUrls = []; shell.openExternal = async (url) => { globalThis.__scAcceptanceOpenedUrls.push(url); }; });
    page = await application.firstWindow(); page.on('pageerror', (error) => rendererErrors.push(error.message));
    await page.waitForSelector('.nav', { timeout: 30000 });
    await check('damaged task data is isolated before the first IPC action', async () => {
      const notice = page.locator('.state-warnings');
      await notice.waitFor();
      const entries = await page.evaluate(() => window.api.stateWarnings());
      assert.equal(entries.length, 1);
      assert.match(entries[0].backup, /^workbench\.json\.damaged-[0-9a-f-]+$/);
      assert.equal(fs.readFileSync(path.join(userData, entries[0].backup), 'utf8'), broken);
      assert(!(await notice.innerText()).includes('private-fixture'));
      await notice.locator('button').last().click();
      await notice.waitFor({ state: 'hidden' });
      return { originalPreserved: true };
    });
    const added = await page.evaluate((port) => window.api.addServer({ name: 'packaged-v18-fixture', host: '127.0.0.1', port, username: 'fixture', authType: 'password', password: 'fixture' }), sshd.address().port);
    assert(added.ok, added.error); serverId = added.server.id;
    const storage = await page.evaluate(() => window.api.storeInfo());
    await check('first secret is acknowledged only after durable profile initialization', async () => {
      if (process.platform === 'win32' && storage.encryptionAvailable) {
        assert(JSON.parse(fs.readFileSync(path.join(userData, 'Local State'), 'utf8')).os_crypt?.encrypted_key,
          'Windows profile key was missing when the first password save returned');
      }
      return { storage: storage.mode, profileChecked: process.platform === 'win32' && storage.encryptionAvailable };
    });
    await page.evaluate((id) => { window.__scAcceptanceSnapshots = []; window.api.onSnapshot((snapshot) => { if (snapshot.id === id) window.__scAcceptanceSnapshots.push(snapshot); }); }, serverId);
    await check('200ms configuration accepted through real IPC', async () => {
      assert.equal(await page.evaluate(() => window.api.setInterval(200)), 200);
      assert.equal(await page.evaluate((id) => window.api.setFocusedServer(id), serverId), true);
      assert.equal(await page.evaluate(() => window.api.setMonitoringHidden(false)), true);
      await page.waitForFunction(() => window.__scAcceptanceSnapshots.length > 0, undefined, { timeout: 12000 });
      const snapshot = await page.evaluate(() => window.__scAcceptanceSnapshots.at(-1));
      assert.equal(snapshot.gpus.length, 3); return { requestedIntervalMs: 200, observedMonitoring: snapshot.monitoring, simulatedGpuCount: snapshot.gpus.length };
    });
    await check('weekly report reaches SQLite without unavailable error', async () => {
      let history;
      for (let attempt = 0; attempt < 15; attempt++) {
        history = await page.evaluate((id) => window.api.historyQuery({ serverId: id, device: 'all', metric: 'util', rangeMs: 1800000 }), serverId);
        if (history.devices?.some((device) => device.device.startsWith('gpu:'))) break;
        await wait(400);
      }
      assert(history.devices?.some((device) => device.device.startsWith('gpu:')), 'Monitored GPU channels were not written to SQLite');
      const result = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'report', serverId: id, rangeMs: 604800000 }), serverId);
      assert(result.ok, result.error); assert(result.data.devices.length >= 3); assert.equal(result.data.end - result.data.start, 604800000);
      return { devices: result.data.devices.length, rangeDays: 7, coverageIsMeasured: result.data.devices.every((device) => Number.isFinite(device.coveragePercent)) };
    });
    await check('research SQLite worker and sandboxed IPC are available in the installed package', async () => {
      const runs = await page.evaluate(() => window.api.workbenchRequest({ operation: 'runList', limit: 100 })); assert(runs.ok, runs.error); assert(Array.isArray(runs.data));
      return { persistentRunApi: true, generatedAdaptersPackaged: true };
    });
    await check('collector source, sandboxed history, event deduplication and return to direct mode', async () => {
      const result = await page.evaluate((args) => window.api.workbenchRequest(args), { operation: 'sourceSave', serverId, gatewayId: serverId, port: collectorPort, remoteId: 'lab', token, mode: 'headless' });
      assert(result.ok, result.error);
      assert(!JSON.stringify(result.data).includes(token)); assert(result.data.alertsManaged);
      assert(!fs.readFileSync(path.join(userData, 'monitoring-sources.json'), 'utf8').includes(token));
      await page.waitForFunction(() => window.__scAcceptanceSnapshots.at(-1)?.monitoring?.mode === 'headless');
      const history = await page.evaluate((id) => window.api.historyQuery({ serverId: id, device: 'all', metric: 'util', rangeMs: 3600000 }), serverId);
      assert(history.points.some((point) => point.value === 51));
      const deliveries = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'notificationList', serverId: id }), serverId);
      assert(deliveries.ok, deliveries.error); assert.equal(deliveries.data.filter((d) => d.channel === 'remote').length, 1);
      const current = await page.evaluate(() => new Promise((resolve) => {
        const off = window.api.onSnapshot((value) => { off(); resolve(value); });
      }));
      assert.equal(current.gpus[0].name, 'Collector GPU');
      const revert = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'sourceSave', mode: 'ssh', serverId: id }), serverId);
      assert(revert.ok, revert.error);
      await page.waitForFunction(() => window.__scAcceptanceSnapshots.at(-1)?.gpus?.length === 3);
      return { privateToken: true, confirmedRemoteHistory: true, sourceRestored: true };
    });
    await check('desktop notification configuration hides secrets and stays disabled', async () => {
      const url = 'https://example.invalid/' + token;
      const saved = await page.evaluate((url) => window.api.workbenchRequest({ operation: 'notificationSave', settings: { adapter: 'feishu', enabled: false, url } }), url);
      assert(saved.ok && !JSON.stringify(saved).includes(token));
      const test = await page.evaluate(() => window.api.workbenchRequest({ operation: 'notificationTest' }));
      assert(test.ok && test.data.reason === 'disabled' && !test.data.delivered);
      assert(!fs.readFileSync(path.join(userData, 'productivity.json'), 'utf8').includes(token));
      assert((await page.evaluate(() => window.api.workbenchRequest({ operation: 'notificationSave', settings: { clear: true, enabled: false } }))).ok);
      return { redacted: true, sent: false };
    });
    const work = async (operation, fields = {}) => {
      const result = await page.evaluate((req) => window.api.workbenchRequest(req), { operation, ...fields, serverId });
      assert(result.ok, result.error); return result.data;
    };
    await check('task queue revisions and paused edits survive sandboxed IPC without a remote launch', async () => {
      const saved = await work('taskSave', { name: 'Queued', command: 'true' });
      const added = await work('queueChange', { action: 'add', id: saved.id, revision: 0 });
      assert.equal(added.paused, true);
      assert.deepEqual((await work('queueSnapshot')).ids, [saved.id]);
      await work('queueChange', { action: 'remove', id: saved.id, revision: added.revision });
      await work('taskDelete', { id: saved.id });
      assert.equal((await work('queueSnapshot')).ids.length, 0);
      return { initialRevision: added.revision, paused: true };
    });
    await check('simulated Slurm through authenticated SSH, one submission, owned cancellation and accounting', async () => {
      const { id, script } = await work('slurmPreview', { draft: { name: 'sample', partition: '', time: '01:05:00', cwd: '~', gpus: '0', command: 'true' } });
      assert(script.includes('#SBATCH --comment=sc-' + id));
      const first = await work('slurmSubmit', { id }); assert.equal(first.status, 'submitted');
      assert.equal((await work('slurmSubmit', { id })).jobId, '781'); assert.equal(submissions, 1);
      assert.equal((await work('slurmReconcile')).records[0].status, 'queued');
      const check = await work('slurmCancelReview', { jobId: '781' });
      assert.equal(check.owner, 'fixture'); await work('slurmCancel', { token: check.token });
      assert.equal(cancellations, 1); assert.equal((await work('slurmReconcile')).records[0].status, 'cancelled');
      return { submissions, cancellations, simulated: true };
    });
    await check('text read fingerprint and atomic edit through real SFTP', async () => {
      const loaded = await page.evaluate((id) => window.api.sftpReadText(id, '/editable.txt', false), serverId);
      assert(loaded.ok, loaded.error); assert.match(loaded.data.contentHash, /^[a-f0-9]{64}$/); assert.equal(loaded.data.text, 'initial text\n');
      const saved = await page.evaluate(({ id, hash }) => window.api.sftpWriteText(id, '/editable.txt', 'saved text\n', hash), { id: serverId, hash: loaded.data.contentHash });
      assert(saved.ok, saved.error); assert(saved.data.saved); assert.equal(fs.readFileSync(path.join(sshRoot, 'editable.txt'), 'utf8'), 'saved text\n');
      return { contentHashReturned: true, saved: true };
    });
    await check('text edit rejects stale remote content and preserves external edit', async () => {
      const loaded = await page.evaluate((id) => window.api.sftpReadText(id, '/editable.txt', false), serverId); assert(loaded.ok, loaded.error);
      fs.writeFileSync(path.join(sshRoot, 'editable.txt'), 'external newer text\n');
      const result = await page.evaluate(({ id, hash }) => window.api.sftpWriteText(id, '/editable.txt', 'must not overwrite\n', hash), { id: serverId, hash: loaded.data.contentHash });
      assert.equal(result.ok, false); assert.match(result.error, /changed|Reload/i); assert.equal(fs.readFileSync(path.join(sshRoot, 'editable.txt'), 'utf8'), 'external newer text\n');
      assert.equal(fs.readdirSync(sshRoot).some((name) => name.includes('.sc-edit-')), false); return { staleRejected: true, destinationPreserved: true, temporaryFilesRemain: false };
    });
    await check('native Monaco diff, protected window close and SFTP log worker in packaged file protocol', async () => {
      await page.reload();
      await page.locator('.nav-files').first().click();
      const open = (name) => page.locator('.fm-pane').last().getByRole('button', { name, exact: true }).click();
      const drawer = page.getByRole('dialog');
      const close = () => drawer.locator('.sheet-buttons button').last().click();
      const btn = (name) => drawer.getByRole('button', { name, exact: true });
      await open('vision.yaml');
      await page.locator('.code-stage .view-lines').first().waitFor();
      await btn('Find and replace').click();
      await page.locator('.find-bar input').first().fill('12000');
      await page.locator('.find-bar input').last().fill('16000');
      await btn('Replace all').click();
      await page.waitForSelector('.viewer-dlg[data-unsaved=true]');
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await page.locator('.editor-status').waitFor();
      await btn('Review changes').click();
      await page.locator('.monaco-diff-editor .modified .view-lines').getByText('16000').first().waitFor();
      await btn('Save to server').click();
      await page.waitForFunction(() => !document.querySelector('[data-unsaved=true]'));
      assert.equal(fs.readFileSync(path.join(sshRoot, 'vision.yaml'), 'utf8'), 'trainer:\n  steps: 16000\n');
      await close(); await open('events.log');
      await page.locator('.log-line').first().waitFor();
      assert(await page.locator('.log-line').count() < 100);
      await drawer.getByRole('searchbox').fill('training complete');
      await btn('Search').click();
      await page.locator('.log-line mark').filter({ hasText: 'training complete' }).waitFor();
      await close();
      return { windowPreserved: true, changed: '12000 -> 16000', scanned: 540018 };
    });
    await check('language and close settings preserve update and status fields', async () => {
      const autoInstallSupported = process.platform !== 'darwin';
      assert.equal(await page.evaluate(() => window.api.setUpdateAutoInstall(true)), autoInstallSupported);
      assert.equal(await page.evaluate(() => window.api.setAppLanguage('de')), true);
      assert.equal(await page.evaluate(() => window.api.setAppSettings({ closeAction: 'minimize' })), true);
      const saved = JSON.parse(fs.readFileSync(path.join(userData, 'appsettings.json'), 'utf8'));
      assert.equal(saved.updateAutoInstall, autoInstallSupported); assert.equal(saved.language, 'de'); assert.equal(saved.closeAction, 'minimize'); assert.equal(saved.statusPage.token, 'isolated-fixture-token'); assert.equal(saved.acceptanceMarker, 'isolated');
      await page.evaluate(() => window.api.setUpdateAutoInstall(false)); await page.evaluate(() => window.api.setAppSettings({ closeAction: 'exit' }));
      return { retainedUpdateSetting: true, retainedStatusSetting: true, retainedUnknownSetting: true };
    });
    await check('workspace create update list delete through actual IPC', async () => {
      const created = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'workspaceSave', workspace: { id: 'native-workspace', serverId: id, name: 'Experiment A', cwd: '/work/a', gpu: '0,1' } }), serverId); assert(created.ok, created.error);
      const updated = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'workspaceSave', workspace: { id: 'native-workspace', serverId: id, name: 'Experiment B', cwd: '/work/b' } }), serverId); assert(updated.ok, updated.error);
      const listed = await page.evaluate((id) => window.api.workbenchRequest({ operation: 'workspaceList', serverId: id }), serverId); assert(listed.ok, listed.error); assert.equal(listed.data.find((workspace) => workspace.id === 'native-workspace').cwd, '/work/b');
      const deleted = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceDelete', id: 'native-workspace' })); assert(deleted.ok, deleted.error);
      const remaining = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' })); assert(remaining.ok, remaining.error); assert.equal(remaining.data.some((workspace) => workspace.id === 'native-workspace'), false);
      return { created: true, updated: true, listed: true, deleted: true };
    });
    await check('configuration backup preview and apply through real hook', async () => {
      const exported = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupExport' })); assert(exported.ok, exported.error); assert.equal(exported.data.credentialsIncluded, false);
      assert.equal(/"password"\s*:/.test(JSON.stringify(exported.data)), false);
      const backup = exported.data; backup.workspaces = [{ id: 'native-imported-workspace', serverId, name: 'Imported', cwd: '/imported' }];
      backup.state.rules = [{ id: 'fixture-offline', serverId, name: 'Offline', metric: 'offline', threshold: 85, recovery: 80, enabled: true }];
      backup.state.watches = [{ id: 'fixture-memory', serverId, minFreeGiB: 120, durationSeconds: 30, enabled: true }];
      const changed = structuredClone(backup); changed.servers[0].host = 'changed.example';
      const rejected = await page.evaluate((value) => window.api.workbenchRequest({ operation: 'backupImport', backup: value, apply: false }), changed);
      assert.equal(rejected.ok, false, 'Cannot switch the endpoint of an existing host');
      const preview = await page.evaluate((value) => window.api.workbenchRequest({ operation: 'backupImport', backup: value, apply: false }), backup); assert(preview.ok, preview.error); assert.equal(preview.data.applied, false);
      let listed = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' })); assert.equal(listed.data.some((workspace) => workspace.id === 'native-imported-workspace'), false);
      const applied = await page.evaluate((value) => window.api.workbenchRequest({ operation: 'backupImport', backup: value, apply: true }), backup); assert(applied.ok, applied.error); assert.equal(applied.data.applied, true);
      const rules = await page.evaluate(() => window.api.workbenchRequest({ operation: 'ruleList' }));
      const offline = rules.data.find((rule) => rule.id === 'fixture-offline');
      assert.equal(offline.enabled, false); assert.equal(offline.threshold, 1); assert.equal(offline.recovery, 0);
      const watches = await page.evaluate(() => window.api.workbenchRequest({ operation: 'watchList' }));
      assert.equal(watches.data.find((watch) => watch.id === 'fixture-memory').enabled, false);
      listed = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' })); assert.equal(listed.data.find((workspace) => workspace.id === 'native-imported-workspace').cwd, '/imported');
      const receipts = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupResults' })); assert(receipts.ok, receipts.error);
      assert.equal(receipts.data.find((item) => item.operationId === applied.data.operationId)?.status, 'committed');
      assert(fs.existsSync(path.join(userData, 'configuration-before-import.json'))); return { credentialsOmitted: true, previewMutatedNothing: true, conflictingHostRejected: true, importedAlertsDisabled: true, applied: true, recoveryFileWritten: true };
    });
    await check('failed backup commit rolls server and workspace state back', async () => {
      const exported = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupExport' })); assert(exported.ok, exported.error);
      const beforeServers = await page.evaluate(() => window.api.listServers());
      const beforeWorkspaces = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' }));
      const beforeRules = await page.evaluate(() => window.api.workbenchRequest({ operation: 'ruleList' }));
      const backup = exported.data;
      backup.servers[0].name = 'Must be rolled back'; backup.servers[0].notes = 'Must be rolled back';
      backup.servers.push({ id: 'native-must-rollback', name: 'Rollback fixture', host: '127.0.0.1', port: sshd.address().port, username: 'fixture', authType: 'password' });
      backup.workspaces.push({ id: 'native-must-rollback-workspace', serverId: 'native-must-rollback', name: 'Rollback', cwd: '/rollback' });
      backup.state.rules = [{ id: 'native-must-rollback-rule', serverId, name: 'Rollback rule', metric: 'temperature', threshold: 90, recovery: 80, enabled: true }];
      const block = path.join(userData, 'productivity.json.tmp'); fs.mkdirSync(block);
      try {
        const result = await page.evaluate((value) => window.api.workbenchRequest({ operation: 'backupImport', backup: value, apply: true }), backup);
        assert.equal(result.ok, false, 'Blocked persistence must reject the import');
      } finally { fs.rmdirSync(block); }
      assert.deepEqual(await page.evaluate(() => window.api.listServers()), beforeServers);
      assert.deepEqual(await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' })), beforeWorkspaces);
      assert.deepEqual(await page.evaluate(() => window.api.workbenchRequest({ operation: 'ruleList' })), beforeRules);
      const onDiskServers = JSON.parse(fs.readFileSync(path.join(userData, 'servers.json'), 'utf8'));
      const onDiskWorkbench = JSON.parse(fs.readFileSync(path.join(userData, 'workbench.json'), 'utf8'));
      assert.equal(onDiskServers.servers.some((server) => server.id === 'native-must-rollback'), false);
      assert.equal(onDiskWorkbench.rules.some((rule) => rule.id === 'native-must-rollback-rule'), false);
      return { rejected: true, serverMemoryRestored: true, workspaceMemoryRestored: true, ruleMemoryRestored: true, externalFilesRestored: true };
    });
    await check('reopening a service reuses one forwarding and transports bytes', async () => {
      const localPort = await availablePort(), request = { operation: 'serviceOpen', serverId, name: 'web', localPort, remotePort };
      const first = await page.evaluate((value) => window.api.workbenchRequest(value), request); assert(first.ok, first.error);
      const second = await page.evaluate((value) => window.api.workbenchRequest(value), request); assert(second.ok, second.error);
      const list = await page.evaluate(() => window.api.forwardingsList()); const matching = list.filter((rule) => rule.serverId === serverId && rule.localPort === localPort && rule.remotePort === remotePort);
      assert.equal(matching.length, 1, 'Repeated service opening created duplicate forwarding rules'); assert.equal(matching[0].status, 'listening');
      const socket = net.connect(localPort, '127.0.0.1'); sockets.add(socket); socket.on('error', () => {});
      await within(new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); }), 5000);
      const received = new Promise((resolve, reject) => { socket.once('data', resolve); socket.once('error', reject); }); socket.write('native-service-marker'); assert.equal((await within(received, 5000)).toString(), 'native-service-marker'); socket.destroy();
      const opened = await application.evaluate(() => globalThis.__scAcceptanceOpenedUrls);
      assert.equal(opened.filter((url) => url === 'http://127.0.0.1:' + localPort).length, 2);
      return { forwardingRules: matching.length, repeatedOpenSucceeded: true, roundTripVerified: true, browserWasStubbed: true };
    });
    for (const boundary of ['servers.json', 'workbench.json', 'productivity.json']) await check('forced main-process exit during import after ' + boundary, async () => {
      const exported = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupExport' })); assert(exported.ok, exported.error);
      const marker = 'crash-' + boundary.replace('.json', ''), backup = exported.data;
      backup.servers.push({ id: marker, name: marker, host: '127.0.0.1', port: sshd.address().port, username: 'fixture', authType: 'password' });
      backup.workspaces.push({ id: marker, serverId: marker, name: marker, cwd: '/crash-fixture' });
      await page.evaluate(async (id) => { await window.api.setAppLanguage('en'); localStorage.setItem('sc.lang', 'en'); localStorage.setItem('sc.pendingImport.' + id, JSON.stringify({ 'sc.lang': 'fr' })); }, marker);
      await application.evaluate((_electron, target) => {
        const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path'), rename = fs.renameSync;
        fs.renameSync = function (from, to) { const result = rename.call(this, from, to); if (path.basename(String(to)) === target) process.kill(process.pid, 'SIGKILL'); return result; };
      }, boundary);
      const exited = new Promise((resolve) => application.process().once('exit', resolve));
      void page.evaluate(({ value, id }) => window.api.workbenchRequest({ operation: 'backupImport', backup: value, apply: true, operationId: id }), { value: backup, id: marker }).catch(() => {});
      await within(exited, 10000); application = null;
      assert(fs.existsSync(path.join(userData, 'configuration-import-journal.json')), 'Interrupted import must have a recovery journal');
      application = await _electron.launch({ executablePath, env: { ...process.env, SC_USER_DATA: userData }, timeout: 15000 });
      page = await application.firstWindow(); page.on('pageerror', (error) => rendererErrors.push(error.message));
      await page.waitForSelector('.nav');
      await page.waitForFunction((id) => localStorage.getItem('sc.pendingImport.' + id) === null, marker);
      assert.equal(await page.evaluate(() => localStorage.getItem('sc.lang')), 'en', 'Interrupted import must not change presentation preferences');
      const servers = await page.evaluate(() => window.api.listServers()); assert.equal(servers.some((server) => server.id === marker), false);
      assert.equal((await page.evaluate(() => window.api.storeInfo())).keychainLocked, false);
      assert.equal(servers.find((s) => s.id === serverId)?.hasPassword, storage.encryptionAvailable);
      const workspaces = await page.evaluate(() => window.api.workbenchRequest({ operation: 'workspaceList' })); assert.equal(workspaces.data.some((workspace) => workspace.id === marker), false);
      const results = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupResults' })); assert.equal(results.data[0].status, 'failed'); assert.match(results.data[0].error, /Interrupted/);
      assert.equal(fs.existsSync(path.join(userData, 'configuration-import-journal.json')), false);
      return { forcedExit: true, restarted: true, originalConfigurationRestored: true, failedReceiptQueryable: true, credentialPolicyRestored: true };
    });
    await check('committed presentation changes restore on the first native restart', async () => {
      const exported = await page.evaluate(() => window.api.workbenchRequest({ operation: 'backupExport' }));
      assert(exported.ok, exported.error);
      const operationId = 'committed-presentation';
      const result = await page.evaluate(({ backup, operationId }) => window.api.workbenchRequest({
        operation: 'backupImport', backup, operationId, apply: true,
      }), { backup: exported.data, operationId });
      assert(result.ok, result.error); assert.equal(result.data.operationId, operationId); assert.equal(result.data.status, 'committed');
      // Emulate the staged UI data left when the renderer exits after the commit but before handling its receipt.
      await page.evaluate((id) => localStorage.setItem('sc.pendingImport.' + id, JSON.stringify({
        'sc.lang': 'fr', 'sc.density.user': 'compact', 'sc.opaque': '1', 'sc.theme.user': 'light', 'sc.navHidden': '1', 'sc.tempAlert': '91',
      })), operationId);
      await within(application.close(), 15000);
      application = await _electron.launch({ executablePath, env: { ...process.env, SC_USER_DATA: userData }, timeout: 30000 });
      page = await application.firstWindow(); page.on('pageerror', (error) => rendererErrors.push(error.message));
      await page.waitForSelector('.nav-toggle');
      assert.deepEqual(await page.evaluate((id) => {
        const root = document.documentElement;
        return [root.lang, root.dataset.density, root.dataset.theme, root.dataset.material, document.querySelector('.sidebar').hidden,
          localStorage.getItem('sc.tempAlert'), localStorage.getItem('sc.pendingImport.' + id)];
      }, operationId), ['fr', 'compact', 'light', 'solid', true, '91', null]);
      await page.waitForFunction(async () => (await window.api.getAppSettings()).language === 'fr');
      return { firstLaunch: true, nativeAndRendererLanguage: 'fr', preferencesApplied: true, pendingRemoved: true };
    });
    await check('no uncaught renderer errors', async () => { assert.deepEqual(rendererErrors, []); return { errors: rendererErrors.length }; });
    await page.screenshot({ path: path.join(artifacts, 'packaged.png') });
  } catch (error) { checks.push({ name: 'acceptance harness setup', passed: false, error: error.message }); console.error(error); }
  finally {
    try { if (application) await within(application.close(), 15000); }
    catch (error) { application?.process()?.kill(); checks.push({ name: 'native app clean shutdown', passed: false, error: error.message }); }
    if (collector) await collector.close();
    for (const socket of sockets) socket.destroy();
    if (sshd) await within(new Promise((resolve) => sshd.close(resolve)), 5000).catch((error) => checks.push({ name: 'SSH fixture shutdown', passed: false, error: error.message }));
    if (echo) await within(new Promise((resolve) => echo.close(resolve)), 5000).catch((error) => checks.push({ name: 'TCP fixture shutdown', passed: false, error: error.message }));
    if (path.dirname(temporary) === os.tmpdir() && path.basename(temporary).startsWith('sc-packaged-v18-')) { fs.rmSync(temporary, { recursive: true, force: true }); report.cleanup = true; }
    fs.writeFileSync(path.join(artifacts, 'checks.json'), JSON.stringify(report, null, 2) + '\n');
  }
  const failed = checks.filter((check) => !check.passed); console.log(`${checks.length - failed.length}/${checks.length} packaged checks passed; artifacts: ${artifacts}`);
  if (failed.length) process.exitCode = 1;
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
