const assert = require('node:assert/strict');
const { rendererSession } = require('./renderer-session.cjs');
const { installFixture, emitSamples } = require('./renderer-fixture.cjs');

async function checkMaterial(page, panel) {
  const { shell } = require('../src/i18n/locales/en.json');
  const media = await page.context().newCDPSession(page);
  const setMedia = (transparency, contrast = 'no-preference', colors = 'none') => media.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-reduced-transparency', value: transparency },
      { name: 'prefers-contrast', value: contrast },
      { name: 'forced-colors', value: colors },
    ],
  });
  const verify = async (selected, hint, glass) => {
    const actual = await panel.evaluate((drawer) => {
      const filters = [drawer, document.querySelector('.sidebar'), document.querySelector('.topbar')];
      return {
        selected: drawer.querySelector('input[name=panel-material]:checked')?.value,
        applied: document.documentElement.dataset.material,
        hint: drawer.querySelector('#material-hint').innerText.trim(),
        blurred: filters.map((el) => getComputedStyle(el).backdropFilter.includes('blur(')),
      };
    });
    assert.deepEqual(actual, { selected, applied: selected, hint, blurred: [glass, glass, glass] });
  };
  try {
    const choices = panel.getByRole('radiogroup', { name: shell.panelMaterial });
    const system = choices.getByRole('radio', { name: 'System' });
    const glass = choices.getByRole('radio', { name: shell.glass });
    const solid = choices.getByRole('radio', { name: shell.solid });
    await setMedia('no-preference');
    await verify('system', shell.usingGlass, true);
    await setMedia('reduce');
    await verify('system', shell.usingSolid, false);
    await system.press('ArrowRight');
    await verify('glass', shell.usingGlass, true);
    assert.equal(await page.evaluate(() => localStorage.getItem('sc.opaque')), 'glass');
    await setMedia('reduce', 'more');
    await verify('glass', shell.contrastSolid, false);
    await setMedia('no-preference', 'no-preference', 'active');
    await verify('glass', shell.contrastSolid, false);
    await setMedia('no-preference');
    await verify('glass', shell.usingGlass, true);
    await solid.click();
    await verify('solid', shell.usingSolid, false);
    await glass.click();
    await system.click();
    assert.equal(await page.evaluate(() => localStorage.getItem('sc.opaque')), '0');
    await verify('system', shell.usingGlass, true);
    await solid.click();
    console.log('PASS panel choice, arrow keys, OS transparency, high contrast and forced colors');
  } finally {
    await media.send('Emulation.setEmulatedMedia', { features: [] });
    await media.detach();
  }
}

function simulatedIpc() {
  const answers = [], fixture = window.__fixture;
  fixture.answers = answers;
  window.api = new Proxy(window.api, { get(target, key) {
    if (key === 'submitInteractive') return async (...args) => { answers.push(args); return true; };
    if (key === 'getAppSettings') return async () => ({ updateSupported: false, closeAction: 'exit', updateAutoInstall: false });
    if (key === 'checkUpdate') return async () => ({ ok: false, error: 'update offline' });
    if (key === 'transferList') return () => new Promise((resolve) => { fixture.completeListing = () => resolve(fixture.tasks); });
    return target[key];
  } });
}

async function checkWorkflow(browser, url) {
  const { settings, server, backend } = require('../src/i18n/locales/en.json');
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(7000);
  page.setDefaultNavigationTimeout(30000);
  try {
    await page.addInitScript(installFixture, 'en');
    await page.addInitScript(() => {
      const f = window.__fixture;
      f.snippetPending = [];
      window.api = new Proxy(window.api, { get(target, key) {
        if (key === 'exec') return () => new Promise(resolve => {
          f.answerCommand = () => resolve({ ok: false, data: { stdout: 'stdout', stderr: 'stderr', code: 7 }, error: 'Exit code 7' });
        });
        if (key === 'snippetsList') return () => new Promise((resolve) => f.snippetPending.push(resolve));
        if (key === 'snippetsSet') return async (list) => { f.saved = list; f.callbacks.onSnippetsChanged?.(list); return true; };
        if (key === 'forwardingsList') return () => new Promise((resolve) => { f.resolveRules = resolve; });
        if (key === 'forwardingsStop') return async (id) => {
          f.stopped = id; f.callbacks.onForwardingsChanged([{ ...f.rule, status: 'stopped', enabled: false, error: '' }]);
          return { ok: true, data: true };
        };
        return target[key];
      } });
    });
    await page.goto(url);
    await emitSamples(page);
    await page.locator('.nav-server').first().click();
    await page.locator('.gpu-card').first().waitFor();
    await page.waitForFunction(() => window.__fixture.snippetPending.length > 0);
    await page.locator('.sidebar-foot button').last().click();
    await page.locator('#settings-tab-workflow').click();
    await page.locator('.sheet-grip').press('Home');
    await page.waitForFunction(() => window.__fixture.snippetPending.length > 1 && window.__fixture.resolveRules);
    const pane = page.locator('#settings-workflow');
    const save = pane.getByRole('button', { name: settings.saveSnippets });
    assert(await save.isDisabled());
    assert(await pane.getByRole('button', { name: settings.addSnippet }).isDisabled());
    await page.evaluate(() => {
      const f = window.__fixture;
      f.rule = { id: 'retry', serverId: 'fake1', localPort: 10001, remotePort: 11001, remoteHost: 'a'.repeat(70) + '.invalid',
        enabled: true, status: 'error', error: 'offline fixture' };
      f.callbacks.onForwardingsChanged([f.rule]);
      f.resolveRules([]);
      f.snippetPending.at(-1)([{ id: 'cmd', name: 'Before', cmd: 'echo fixture' }]);
    });
    await pane.getByText(settings.fwRetry).waitFor();
    await pane.getByText('offline fixture').waitFor();
    await pane.getByRole('button', { name: settings.fwStart }).waitFor();
    await pane.locator('.snippet-fields input').first().fill('  ');
    assert(await save.isDisabled());
    assert(await pane.getByText(settings.incompleteSnippet).isVisible());
    let warning;
    page.once('dialog', async (dialog) => { warning = dialog.message(); await dialog.dismiss(); });
    await page.keyboard.press('Escape');
    assert.equal(warning, settings.discardSnippets);
    assert.equal(await pane.locator('.snippet-fields input').first().inputValue(), '  ');
    await pane.locator('.snippet-fields input').first().fill('Updated');
    await pane.getByLabel(settings.fwLocalPort).fill('1e3');
    await pane.getByLabel(settings.fwRemotePort).fill('8080');
    await pane.getByLabel(settings.fwServer).selectOption('fake1');
    await pane.getByText(backend.portInvalid).waitFor();
    const add = pane.getByRole('button', { name: settings.fwAdd, exact: true });
    assert(await add.isDisabled());
    assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await pane.getByLabel(settings.fwLocalPort).fill('8080');
    assert(await add.isEnabled());
    await pane.getByRole('button', { name: settings.fwStop, exact: true }).click();
    await pane.getByText(settings.fwStopped).waitFor();
    assert.equal(await page.evaluate(() => window.__fixture.stopped), 'retry');
    await save.click();
    await page.getByText(settings.snippetsSaved).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__fixture.saved), [{ id: 'cmd', name: 'Updated', cmd: 'echo fixture' }]);
    await page.evaluate(() => window.__fixture.snippetPending[0]([]));
    await page.keyboard.press('Escape');
    const choices = page.getByRole('combobox', { name: server.quickCommands });
    await choices.waitFor();
    assert.deepEqual(await choices.locator('option').allTextContents(), [server.quickCommands, 'Updated']);
    await choices.selectOption('cmd');
    await page.waitForFunction(() => window.__fixture.answerCommand);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__fixture.answerCommand());
    await page.waitForFunction(() => !document.querySelector('.main select.mini:disabled'));
    assert.equal(await page.locator('.dialog pre').count(), 0, 'late result must not reopen the dismissed dialog');
    await choices.selectOption('cmd');
    await page.evaluate(() => window.__fixture.answerCommand());
    await page.locator('.dialog [role="alert"]').filter({ hasText: 'Exit code 7' }).waitFor();
    assert.match(await page.locator('.dialog pre').innerText(), /stdout\s+stderr/);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__fixture.callbacks.onSnippetsChanged([]));
    await choices.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('PASS workflow ignores stale lists, protects quick commands and displays forwarding retries in a narrow drawer');
  } catch (error) {
    await page.screenshot({ path: 'test-artifacts/workflow-settings-failure.png' });
    console.error(errors); throw error;
  } finally { await page.close(); }
}

async function checkParallel(browser, url) {
  const page = await browser.newPage({ viewport: { width: 950, height: 700 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  page.setDefaultNavigationTimeout(30000);
  try {
    await page.addInitScript(installFixture, 'en');
    await page.addInitScript(() => {
      const f = window.__fixture;
      f.run = null;
      f.attempts = 0;
      f.history = ['new', 'old', 'x'.repeat(4096)].map((command, i) => ({
        id: String(i), at: Date.now(), command, servers: ['Demo training'], source: 'parallel', ok: i === 0,
      }));
      const actions = {
        parallelCurrent: async () => structuredClone(f.run),
        parallelRun: async (ids, command) => {
          f.attempts++;
          const row = { serverId: ids[0], name: 'Demo training', text: '', truncated: false, status: 'running', code: null, signal: null };
          f.run = { runId: '42', revision: 0, rows: [row], command, status: 'running', historyError: false, historySkipped: false };
          return { ok: true, data: f.run.runId };
        },
        parallelStop: async () => {
          Object.assign(f.run, { status: 'stopped', revision: 4 });
          f.run.rows[0].status = 'stopped';
          f.callbacks.onParallelData({ ...f.run.rows[0], text: '', retained: f.run.rows[0].text.length, runId: '42', revision: 3, done: true });
          f.callbacks.onParallelDone({ runId: '42', status: 'stopped', historyError: false, historySkipped: false, revision: 4 });
          return true;
        },
        parallelClear: async () => { f.run = null; return true; },
        cmdHistoryList: async query => {
          if (query === 'old') await new Promise(resolve => { f.release = resolve; });
          return { ok: true, data: f.history.filter(h => h.command.includes(query)) };
        },
        cmdHistoryDelete: async () => ({ ok: false, error: 'write denied' }),
        cmdHistoryClear: async () => { f.history = []; return { ok: true, data: true }; },
      };
      window.api = new Proxy(window.api, { get: (target, key) => actions[key] || target[key] });
    });
    await page.goto(url);
    await emitSamples(page);
    const routes = page.locator('.nav > button');
    await routes.nth(1).click();
    await page.locator('.pc-server').first().click();
    const input = page.locator('.pc-cmd input');
    await input.fill('sample');
    await input.press('Enter');
    await page.locator('.pc-out[data-status="running"]').waitFor();
    assert(await input.isDisabled());
    await page.keyboard.press('Enter');
    await page.evaluate(() => {
      const f = window.__fixture;
      f.run.revision = 1; f.run.rows[0].text = 'first';
      f.callbacks.onParallelData({ ...f.run.rows[0], runId: '42', retained: 5, revision: 1 });
    });
    const output = page.locator('.pc-out-body');
    await output.filter({ hasText: 'first' }).waitFor();
    await routes.first().click();
    await output.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      const f = window.__fixture;
      f.run.revision = 2; f.run.rows[0].text = 'first\nsecond';
    });
    await routes.nth(1).click();
    await output.waitFor();
    assert.equal(await output.innerText(), 'first\nsecond');
    await page.evaluate(() => {
      window.__fixture.callbacks.onParallelData({ runId: 'old', revision: 4, serverId: 'fake1', text: 'stale' });
    });
    await page.locator('.pc-toolbar button').click();
    await page.locator('.pc-out[data-status="stopped"]').waitFor();
    assert.equal(await page.evaluate(() => window.__fixture.attempts), 1);
    assert.equal(await output.innerText(), 'first\nsecond');
    await page.locator('.pc-history-toggle').click();
    await page.locator('.pc-history-row').first().waitFor();
    await page.locator('.sheet-grip').press('Home');
    assert(await page.locator('.pc-history-cmd').last().isDisabled());
    assert(await page.locator('.pc-history').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const search = page.locator('.pc-search input');
    await search.fill('old');
    await page.waitForFunction(() => window.__fixture.release);
    await search.fill('new');
    await page.waitForFunction(() => document.querySelectorAll('.pc-history-row').length === 1);
    await page.evaluate(() => window.__fixture.release());
    await page.locator('.pc-history-row .sheet-icon').first().click();
    await page.locator('.pc-history .pc-error').filter({ hasText: 'write denied' }).waitFor();
    await page.locator('.pc-history-cmd').first().click();
    assert.equal(await input.inputValue(), 'new');
    await page.locator('.pc-history-toggle').click();
    await page.locator('.pc-history-clear').click();
    await page.locator('.pc-history-confirm .primary').click();
    await page.locator('.pc-history-empty').filter({ hasText: 'No commands' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.pc-summary .btn').click();
    await output.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('PASS parallel execution, navigation, stop, late updates, search order, truncation, delete failure and explicit clearing');
  } catch (error) {
    await page.screenshot({ path: 'test-artifacts/parallel-failure.png' });
    console.error(errors); throw error;
  } finally { await page.close(); }
}

async function verify(browser, url) {
  await checkWorkflow(browser, url);
  await checkParallel(browser, url);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.addInitScript(installFixture, 'en'); await page.addInitScript(simulatedIpc); await page.goto(url);
    await emitSamples(page);
    await page.locator('.resource-card').first().waitFor();
    await page.waitForFunction(() => window.__fixture.completeListing && window.__fixture.callbacks.onTransferUpdate);
    await page.evaluate(() => {
      const { callbacks, tasks, completeListing } = window.__fixture;
      callbacks.onTransferUpdate({ ...tasks[0], name: 'new-progress.pt', transferred: 5 * 1024 ** 3 });
      completeListing();
    });
    for (const [opener, name, width] of [
      ['.transfer-entry', 'transfer', 860], ['.alert-entry', 'alerts', 500], ['.sidebar-foot button:last-child', 'settings', 680],
    ]) {
      const button = page.locator(opener);
      await button.click();
      const panel = page.locator('.sheet[role=dialog]'), grip = panel.getByRole('separator');
      await panel.waitFor();
      const bounds = () => panel.evaluate((node) => ({
        width: node.offsetWidth, inside: node.contains(document.activeElement), overflow: node.scrollWidth > node.clientWidth + 1,
        motion: getComputedStyle(node).animationDuration,
      }));
      const initial = await bounds();
      assert.equal(initial.width, width); assert(initial.inside && !initial.overflow);
      assert(parseFloat(initial.motion) <= 0.01);
      await grip.press('ArrowLeft'); assert.equal((await bounds()).width, width + 20);
      await grip.press('Tab'); assert((await bounds()).inside);
      const expand = panel.locator('.sheet-buttons button').first();
      await expand.click(); assert((await bounds()).width > width);
      await expand.click(); assert.equal((await bounds()).width, width + 20);
      await grip.press('Home'); assert(!(await bounds()).overflow);
      await grip.press('Enter');
      if (name === 'transfer') {
        const search = panel.getByRole('searchbox');
        await panel.getByText('new-progress.pt', { exact: true }).waitFor();
        await search.fill('missing'); assert.equal(await panel.locator('.td-task').count(), 0);
        await search.fill('new-progress'); assert.equal(await panel.locator('.td-task').count(), 1);
      }
      if (name === 'settings') {
        await checkMaterial(page, panel);
        await panel.locator('#settings-tab-monitoring').click();
        await panel.locator('#monitor-crit').press('End');
        await panel.locator('#monitor-warn').press('Home');
        assert.deepEqual(await panel.locator('.threshold-row output').allTextContents(), ['10%', '75%', '100%']);
        assert.equal(await panel.getByRole('combobox', { name: /Refresh interval.*2/ }).count(), 1);
        await panel.locator('#settings-tab-updates').click();
        await panel.locator('#settings-updates button').first().click();
        await panel.getByText('update offline').waitFor();
        assert(await panel.locator('#settings-updates input[type=checkbox]').isDisabled());
      }
      await grip.focus(); await page.keyboard.press('Escape'); await panel.waitFor({ state: 'hidden' });
      assert(await button.evaluate((b) => b === document.activeElement));
      console.log('PASS ' + name + ' focus, resize, expand and restore');
    }
    await page.evaluate(() => ['one', 'one', 'two'].forEach((reqId) => window.__fixture.callbacks.onKeyboardInteractive({ reqId, title: reqId, prompts: ['Code'] })));
    await page.locator('#ki-0').fill('123'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#ki-title')?.textContent === 'two');
    assert.equal(await page.locator('#ki-0').inputValue(), ''); await page.keyboard.press('Escape');
    await page.locator('#ki-title').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.__fixture.answers), [['one', ['123']], ['two', []]]);
    console.log('PASS concurrent authentication prompts keep independent answers');
    await page.locator('.nav-toggle').click(); assert(await page.locator('.sidebar').isHidden());
    await page.reload(); await emitSamples(page);
    assert(await page.locator('.sidebar').isHidden());
    assert.equal(await page.evaluate(() => document.documentElement.dataset.material), 'solid');
    await page.locator('.nav-toggle').click();
    await page.locator('.sidebar-foot button').last().click();
    await page.locator('#settings-tab-monitoring').click();
    assert.deepEqual(await page.locator('.threshold-row output').allTextContents(), ['10%', '75%', '100%']);
    assert.equal(await page.locator('#monitor-crit').inputValue(), '100');
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'sc.panel.settings.width') throw new DOMException('Full', 'QuotaExceededError');
        return save.call(this, key, value);
      };
    });
    await page.locator('.sheet-grip').press('ArrowLeft');
    await page.locator('.toast.warn').filter({ hasText: require('../src/i18n/locales/en.json').shell.storageWarning }).waitFor();
    assert.equal(await page.locator('.sheet-grip').getAttribute('aria-valuenow'), '700');
    assert.equal(await page.evaluate(() => localStorage.getItem('sc.panel.settings.width')), '680');
    console.log('PASS storage quota errors leave the drawer usable and warn about unsaved preferences');
    await page.keyboard.press('Escape');
    console.log('PASS monitoring thresholds including 100 percent persist on reload');
    await page.locator('.nav-server').first().click();
    await page.locator('.gpu-card').first().waitFor();
    await page.evaluate(() => window.__fixture.callbacks.onStatus({ id: 'fake1', status: 'online', lane: 'system', laneHealth: { system: { healthy: false } } }));
    await page.waitForFunction(() => [...document.querySelectorAll('[data-console-kpi]')].some((n) => /CPU/i.test(n.dataset.consoleKpi) && n.textContent === '—'));
    assert(await page.locator('.gpu-card').first().isVisible());
    assert.deepEqual(errors, []);
    console.log('PASS persisted appearance, navigation and independent sampling failure');
  } catch (error) {
    await page.screenshot({ path: 'test-artifacts/desktop-regressions-failure.png' });
    console.error(errors); throw error;
  } finally { await page.close(); }
}
rendererSession(verify).catch((error) => { console.error(error); process.exitCode = 1; });
