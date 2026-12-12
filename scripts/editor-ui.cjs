const { rendererSession } = require('./renderer-session.cjs');
const { installFixture, emitSamples } = require('./renderer-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(__dirname, '../test-artifacts/editor');
fs.mkdirSync(out, { recursive: true });

function fixtures() {
  const state = window.__fixture;
  state.logs = 0; state.edits = []; state.rotated = false;
  const PAGE = 256 * 1024;
  const data = new Uint8Array(PAGE * 3 + 10).fill(65);
  for (let i = 120; i < data.length; i += 121) data[i] = 10;
  data.set(new TextEncoder().encode('🧪跨块匹配'), PAGE - 1);
  data.set(new TextEncoder().encode('🧪跨块匹配'), PAGE * 2 + 501);
  const types = ['vision.yaml', 'train.py', 'config.json', 'long.log'];
  const texts = ['# schedule\ntrainer:\n  steps: 12000\n  batch: 32\n  precision: fp16\n  cache: true\n', '\ufeffdef train():\r\n    return 32\r\n', '{"steps":12000,"batch":32}\n'];
  const original = window.api;
  window.api = new Proxy(original, { get: (target, key) => {
    if (key === 'sftpList') return async () => ({ ok: true, data: { path: '/home/demo', entries: types.map((name, index) => ({
      name, type: 'file', path: '/home/demo/' + name, size: texts[index]?.length || data.length, mtime: 5000,
    })) } });
    if (key === 'sftpReadText') return async (_id, file) => {
      const index = types.indexOf(file.split('/').pop());
      return { ok: true, data: { text: texts[index], truncated: false, contentHash: (state.edits.length ? 'b' : 'a').repeat(64) } };
    };
    if (key === 'sftpWriteText') return async (_id, _path, content, hash) => {
      state.edits.push({ content, hash });
      if (state.edits.length === 1) {
        texts[0] = texts[0].replace('12000', '16000');
        return { ok: false, code: 'TEXT_CHANGED', error: 'Remote file changed' };
      }
      return { ok: true, data: { saved: true, contentHash: 'c'.repeat(64) } };
    };
    if (key === 'sftpReadChunk') return async (_id, _file, offset) => {
      state.logs++;
      if (state.delay) await new Promise((resolve) => setTimeout(resolve, 180));
      if (state.rotated) return { ok: false, code: 'TEXT_CHANGED' };
      const start = Math.max(0, offset - 4), end = Math.min(data.length, offset + PAGE);
      return { ok: true, data: { start, offset, end, raw: data.slice(start, end + 512),
        snapshot: { size: data.length, prefix: 'a'.repeat(64), mtime: 1 }, currentSize: data.length } };
    };
    return target[key];
  } });
}
const checks = [];
const pass = (name) => { checks.push(name); console.log('PASS', name); };
async function run(browser, url) {
  const errors = [];
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'fr', 'de', 'es', 'ja', 'ko', 'pt-BR', 'ru']) {
    const page = await browser.newPage({ viewport: { width: 1320, height: 800 }, locale, reducedMotion: 'reduce' });
    page.on('pageerror', (e) => errors.push(locale + ': ' + e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.text().includes('Could not create web worker')) errors.push(m.text().slice(0, 180));
    });
    const strings = require('../src/i18n/locales/' + locale + '.json');
    const drawer = page.getByRole('dialog');
    const open = (name) => page.locator('.fm-pane').last().getByRole('button', { name, exact: true }).click();
    const close = () => drawer.locator('.sheet-buttons button').last().click();
    const btn = (name) => drawer.getByRole('button', { name, exact: true });
    const bar = page.locator('.find-bar');
    const lines = page.locator('.code-stage .view-lines').first();
    let releaseWorker;
    const holdWorker = new Promise((resolve) => { releaseWorker = resolve; });
    if (locale === 'en') {
      await page.route('**/editor.worker-*.js', async (route) => { await holdWorker; await route.continue(); });
    }
    const fits = () => drawer.evaluate((root) => [root, ...root.querySelectorAll('.viewer-dlg,.sheet-header,.editor-footer,.find-bar,.code-toolbar,.editor-view-tools,.log-controls,.log-hits')].filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className));
    try {
      await page.addInitScript(installFixture, locale); await page.addInitScript(fixtures);
      await page.goto(url); await emitSamples(page);
      await page.locator('.nav-files').first().click(); await page.waitForSelector('.fm-table');
      assert(!(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => r.name.includes('CodeEditor-')))));
      await open('vision.yaml'); await lines.waitFor();
      await btn(strings.editor.findReplace).click();
      await bar.locator('input').first().fill('32'); await bar.locator('input').last().fill('48');
      await btn(strings.editor.replaceAll).click();
      await page.waitForSelector('.viewer-dlg[data-unsaved=true]');
      await lines.filter({ hasText: /batch:\s*48/ }).waitFor();
      if (locale === 'en') {
        await page.screenshot({ path: path.join(out, 'yaml.png') });
        // Hold the first worker download until three in-flight comparisons
        // have been discarded. A late response must not read disposed models.
        for (let i = 0; i < 3; i++) {
          await btn(strings.features.reviewChanges).click();
          await page.locator('.monaco-diff-editor').waitFor();
          await btn(strings.serverManager.edit).click();
        }
        releaseWorker();
        await btn(strings.features.reviewChanges).click();
        await page.locator('.monaco-diff-editor .modified .view-lines').filter({ hasText: /batch:\s*48/ }).first().waitFor();
        await page.locator('.monaco-diff-editor .line-insert').first().waitFor({ state: 'attached' });
        assert.deepEqual(errors, []);
        pass('cancelling comparisons during worker startup preserves the draft and the next diff');
        await page.screenshot({ path: path.join(out, 'diff.png') });
        await btn(strings.textViewer.saveToServer).click();
        await btn(strings.editor.compare).click();
        await drawer.getByText('16000').first().waitFor();
        assert.equal(await page.evaluate(() => window.__fixture.edits.length), 1);
        await btn(strings.editor.keepDraft).click();
        await lines.filter({ hasText: /batch:\s*48/ }).waitFor();
        await btn(strings.features.reviewChanges).click(); await btn(strings.textViewer.saveToServer).click();
        await page.waitForFunction(() => !document.querySelector('[data-unsaved=true]'));
        const saved = await page.evaluate(() => window.__fixture.edits);
        assert.equal(saved[0].hash, 'a'.repeat(64)); assert.equal(saved[1].hash, 'b'.repeat(64));
        assert.match(saved[1].content, /batch: 48\n/);
        assert.equal(saved[0].content, saved[1].content); pass('preview and explicit conflict recovery preserve draft, verify latest fingerprint');
        await close(); await open('train.py'); await lines.waitFor();
        await btn(strings.editor.findReplace).click();
        await bar.locator('input').first().fill('32'); await bar.locator('input').last().fill('64');
        await btn(strings.editor.replaceAll).click(); await btn(strings.features.reviewChanges).click();
        await btn(strings.textViewer.saveToServer).click(); await page.waitForFunction(() => !document.querySelector('[data-unsaved=true]'));
        assert.equal(await page.evaluate(() => window.__fixture.edits[2].content), '\ufeffdef train():\r\n    return 64\r\n');
        pass('Python file preserves BOM and CRLF on edit');
        await close(); await open('config.json'); await lines.waitFor();
        await page.locator('[data-language=json] .view-lines .view-line span span:nth-child(2)').first().waitFor();
        await close(); pass('JSON model and language worker load on demand');
      } else {
        await drawer.getByRole('separator').press('Home'); assert.deepEqual(await fits(), [], locale + ' editor');
        await btn(strings.features.reviewChanges).click(); await page.waitForSelector('.monaco-diff-editor');
        assert.deepEqual(await fits(), [], locale + ' diff');
        await close();
        page.once('dialog', (d) => d.accept()); await btn(strings.editor.discard).click();
      }
      await open('long.log');
      await drawer.locator('.log-line').first().waitFor(); assert.equal(await page.evaluate(() => window.__fixture.logs), 1);
      assert((await drawer.locator('.log-line').count()) < 100);
      await drawer.getByRole('separator').press('Home');
      await drawer.getByRole('searchbox').fill('🧪跨块匹配');
      await btn(strings.files.searchBtn).click();
      await drawer.locator('mark').filter({ hasText: '🧪跨块匹配' }).first().waitFor();
      await drawer.getByTitle(strings.editor.next, { exact: true }).click();
      await drawer.getByText('2 / 2', { exact: true }).waitFor();
      await drawer.locator('mark').filter({ hasText: '🧪跨块匹配' }).first().waitFor();
      assert.deepEqual(await fits(), [], locale + ' log');
      if (locale === 'en') {
        await page.screenshot({ path: path.join(out, 'logs.png') });
        await page.evaluate(() => { window.__fixture.delay = true; });
        await btn(strings.files.searchBtn).click(); await btn(strings.features.stop).click();
        await page.waitForTimeout(240);
        assert.equal(await btn(strings.features.stop).count(), 0);
        await page.evaluate(() => { window.__fixture.delay = false; window.__fixture.rotated = true; });
        await drawer.getByTitle(strings.editor.prevBlock, { exact: true }).click();
        await drawer.getByText(strings.editor.rotated).waitFor();
        pass('chunk search cancellation, virtual rows, next match, stale results and rotation');
      }
      await close(); await drawer.waitFor({ state: 'hidden' });
      pass(locale + ' narrow editor and log reader');
    } catch (error) {
      console.error(errors); await page.screenshot({ path: path.join(out, locale + '-failure.png') }); throw error;
    } finally { releaseWorker(); await page.close(); }
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify({ checks, errors }, null, 2));
}
rendererSession(run).catch((error) => { console.error(error); process.exitCode = 1; });
