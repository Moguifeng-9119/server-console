const assert = require('node:assert/strict');
const { rendererSession } = require('./renderer-session.cjs');
const { installFixture, emitSamples } = require('./renderer-fixture.cjs');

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

async function verify(browser, url) {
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
        const opaque = panel.getByRole('switch').first();
        await opaque.click({ force: true });
        assert.equal(await page.evaluate(() => document.documentElement.dataset.opaque), 'true');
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
    assert.equal(await page.evaluate(() => document.documentElement.dataset.opaque), 'true');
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
