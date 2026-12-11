const { rendererSession } = require('./renderer-session.cjs');
const { installFixture, emitSamples } = require('./renderer-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const output = path.join(__dirname, '../test-artifacts/collector');
fs.mkdirSync(output, { recursive: true });

function setup() {
  const fixture = window.__fixture, prev = window.api;
  const host = 'fake1', at = Date.now();
  fixture.saved = []; fixture.retries = []; fixture.send = 0;
  const receipt = { id: 'run1', channel: 'workbench', title: 'Timed out', status: 'uncertain', at, history: [], error: 'No confirmation',
    body: 'Training finished', serverId: host, retryable: true };
  window.api = new Proxy(prev, { get: (target, key) => {
    if (key === 'workbenchRequest') return async (req) => {
      let data = [];
      if (req.operation === 'system') data = { filesystems: [], disks: [], networks: [], inodes: [], at, capabilities: {}, platform: 'Linux' };
      if (req.operation === 'sourceGet') data = { mode: 'ssh', sessionOnly: true };
      if (req.operation === 'sourceSave') {
        fixture.saved.push({ mode: req.mode, id: req.remoteId, server: req.serverId });
        if (req.port === 9999) return { ok: false, error: 'Rejected' };
        data = { mode: req.mode, remoteId: req.remoteId, gatewayId: req.gatewayId, port: req.port, configured: true, alertsManaged: true };
        fixture.callbacks.onTelemetryReset(host);
        fixture.callbacks.onSnapshot({ id: host, status: 'online', processes: [], gpus: [], collectedAt: Date.now(),
          monitoring: { mode: req.mode, alertsManaged: true, effectiveIntervalMs: 60000 }, memUsed: 0, memTotal: 0, loadAvg: [0, 0, 0] });
      }
      if (req.operation === 'notificationList') data = [receipt];
      if (req.operation === 'notificationRetry') {
        fixture.retries.push(req);
        receipt.status = 'delivered'; receipt.retryable = false; receipt.error = '';
        receipt.history = [{ at, status: 'delivered', error: '' }]; data = true;
      }
      return { ok: true, data };
    };
    if (key === 'webhookQueue') return async () => { fixture.send++; return { ok: true, data: true }; };
    return target[key];
  } });
}

async function run(browser, url) {
  const languages = ['en', 'zh-CN', 'zh-TW', 'fr', 'de', 'es', 'ru', 'pt-BR', 'ja', 'ko'];
  const errors = [];
  for (const locale of languages) {
    const page = await browser.newPage({ viewport: { width: 928, height: 680 }, reducedMotion: 'reduce', locale });
    page.setDefaultTimeout(6500); page.setDefaultNavigationTimeout(30000);
    page.on('pageerror', (err) => errors.push([locale, err.message]));
    const label = require('../src/i18n/locales/' + locale + '.json');
    const drawer = page.getByRole('dialog');
    const fits = () => drawer.evaluate((root) => [root, ...root.querySelectorAll('.sheet-header,.sheet-body,.source-fields,.alert-content,.delivery-item,button')]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2).map((el) => el.className));
    try {
      await page.addInitScript(installFixture, locale); await page.addInitScript(setup);
      await page.goto(url); await emitSamples(page);
      await page.locator('.resource-card').first().waitFor();
      await page.locator('.alert-entry').click();
      await drawer.getByRole('button', { name: label.deliveries.title, exact: true }).click();
      await drawer.locator('.delivery-item').waitFor();
      await drawer.getByRole('separator').press('Home');
      assert.deepEqual(await fits(), [], locale + ' delivery overflow');
      if (locale === 'en') {
        await drawer.getByRole('button', { name: label.transfer.retryBtn, exact: true }).click();
        assert.equal(await page.evaluate(() => window.__fixture.retries.length), 0);
        await drawer.getByRole('button', { name: label.deliveries.confirm, exact: true }).click();
        await drawer.getByText(label.deliveries.delivered, { exact: true }).first().waitFor();
        assert.equal(await page.evaluate(() => window.__fixture.retries[0].confirm), true);
        await drawer.getByRole('searchbox').fill('not-a-host');
        assert.equal(await drawer.locator('.delivery-item').count(), 0);
      }
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('sc:workbench', { detail: { serverId: 'fake1' } })));
      const trigger = page.locator('.workcenter-context button');
      await trigger.click();
      await drawer.getByRole('button', { name: label.sources.headless, exact: true }).click();
      const apply = drawer.getByRole('button', { name: label.sources.verify, exact: true });
      await apply.click(); await drawer.getByText(label.sources.invalid.token, { exact: true }).waitFor();
      await drawer.getByRole('separator').press('Home');
      assert.deepEqual(await fits(), [], locale + ' source overflow');
      assert.equal(await page.evaluate(() => window.__fixture.saved.length), 0);
      if (locale === 'en') {
        await drawer.locator('input[name=remoteId]').fill('training');
        await drawer.locator('input[name=token]').fill('t'.repeat(40));
        await drawer.locator('input[name=port]').fill('9999'); await apply.click();
        await drawer.getByText('Error: Rejected', { exact: true }).waitFor();
        assert((await trigger.innerText()).includes(label.sources.ssh));
        await drawer.locator('input[name=port]').fill('9187'); await apply.click();
        await drawer.getByText(label.workbench.saved, { exact: true }).waitFor();
        assert.equal(await drawer.locator('input[name=token]').inputValue(), '');
        assert((await trigger.innerText()).includes(label.sources.headless));
        await drawer.locator('input[name=remoteId]').fill('elsewhere'); await apply.click();
        await drawer.getByText(label.sources.invalid.token, { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__fixture.saved.length), 2);
        assert.equal(await page.evaluate(() => window.__fixture.send), 0);
      }
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      assert(await trigger.evaluate((node) => document.activeElement === node));
      console.log('PASS ' + locale + ' source and delivery drawers');
    } catch (error) {
      await page.screenshot({ path: path.join(output, locale + '-failure.png') }); throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'checks.json'), JSON.stringify({ languages, errors, scope: 'Production renderer with simulated IPC, 380px drawers' }, null, 2));
}
rendererSession(run).catch((error) => { console.error(error); process.exitCode = 1; });
