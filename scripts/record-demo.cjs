// Capture the actual production renderer. No SSH, local file browsing or private data.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { rendererSession } = require('./renderer-session.cjs');
const { installFixture } = require('./renderer-fixture.cjs');
const { installProductFixture } = require('./product-fixture.cjs');

const output = path.resolve(__dirname, '../test-artifacts/demo');
const publish = process.argv.includes('--assets');
const artifacts = publish ? path.resolve(__dirname, '../assets') : output;
const screenshots = path.join(artifacts, 'screenshots');
const gif = path.join(artifacts, 'demo/workflow.gif');
const viewport = { width: 1440, height: 930 };
const scenes = [], frames = [], delays = [], errors = [];
for (const dest of [output, screenshots, path.dirname(gif)]) fs.mkdirSync(dest, { recursive: true });

// Pause the renderer's own opening animation before its first frame and
// sample it at 25 fps. Do not cross-fade unrelated screens or animate a PNG.
async function openSheet(page, trigger, ready) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => {
    const capture = (event) => {
      if (event.animationName !== 'sheet-in') return;
      document.removeEventListener('animationstart', capture);
      const animation = event.target.getAnimations().find((item) => item.animationName === 'sheet-in');
      if (animation) { animation.pause(); window.__sheetAnimation = animation; }
    };
    document.addEventListener('animationstart', capture);
  });
  await trigger.click();
  await page.waitForSelector(ready);
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => !!window.__sheetAnimation);
  await page.evaluate(() => document.fonts.ready);
  for (let i = 0; i < 5; i++) {
    await page.evaluate((frame) => { window.__sheetAnimation.currentTime = frame * 40; }, i);
    frames.push(await page.screenshot({ animations: 'allow', caret: 'hide' }));
    delays.push(40);
  }
  await page.evaluate(() => { window.__sheetAnimation.finish(); delete window.__sheetAnimation; });
}

async function shoot(page, name, delay = 0, stable = true) {
  if (stable) {
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(320);
  }
  const state = await page.evaluate(() => ({
    light: document.documentElement.dataset.theme === 'light',
    demo: !!document.querySelector('[data-fixture-caption]')?.offsetHeight,
    overflow: document.documentElement.scrollWidth > innerWidth,
    errors: [...document.querySelectorAll('.toast, .monitor-error')].map((node) => node.textContent),
  }));
  assert.deepEqual(state, { light: true, demo: true, overflow: false, errors: [] }, JSON.stringify({ name, state }));
  const image = await page.screenshot({ animations: 'disabled', caret: 'hide', ...(name ? { path: path.join(screenshots, name + '.png') } : {}) });
  if (name) { scenes.push(name); console.log('Captured ' + name); }
  if (delay) { frames.push(image); delays.push(delay); }
}

async function createPage(browser, url, language) {
  const page = await browser.newPage({ viewport, colorScheme: 'light', reducedMotion: 'no-preference', locale: language === 'en' ? 'en-US' : language, timezoneId: 'Asia/Shanghai' });
  page.setDefaultTimeout(6000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(installFixture, language);
  await page.addInitScript(installProductFixture, language);
  await page.goto(url);
  await page.waitForFunction(() => !!window.__fixture?.callbacks.onSnapshot);
  await page.evaluate(() => window.__productSamples.forEach((sample) => window.__fixture.callbacks.onSnapshot(sample)));
  await page.locator('.resource-card').first().waitFor();
  await page.locator('.brand-mark').evaluate((img) => img.decode());
  return page;
}

async function capture(browser, url) {
  let page;
  try {
    page = await createPage(browser, url, 'zh-CN');
    await shoot(page, 'overview');
    await page.locator('.sidebar-foot button').last().click();
    assert(await page.locator('.material-picker input[value=glass]').isChecked());
    await shoot(page, 'settings');
    await page.keyboard.press('Escape');
    await page.locator('.resource-footer button').first().click();
    await page.locator('.monitor-chart').waitFor();
    await shoot(page, 'history-zh');
    await page.close();
    page = await createPage(browser, url, 'en');
    const tab = (n) => page.locator('.tabs button').nth(n).click();
    const home = () => page.locator('.nav > button').first().click();
    await shoot(page, 'workbench-light', 2300);
    await page.locator('.resource-toolbar input[type=number]').fill('40');
    await shoot(page, 'gpu-filter', 1400);
    await page.locator('.resource-actions button').first().click();
    await page.waitForSelector('.gpu-list.matrix');
    await shoot(page, 'gpu-matrix', 1600);
    await openSheet(page, page.getByRole('button', { name: 'GPU processes', exact: true }), '.ownership-row');
    await shoot(page, 'gpu-processes', 1600);
    await page.keyboard.press('Escape');
    await page.locator('.gpu-model-heading').locator('..').getByRole('button', { name: require('../src/i18n/locales/en.json').workbench.detailed, exact: true }).click();
    await shoot(page, 'gpu-panel');
    await tab(1); await page.waitForSelector('.proc tbody tr');
    await shoot(page, 'processes');
    await tab(4); await page.waitForSelector('.monitor-chart');
    await page.locator('.monitor-ranges button').nth(1).click();
    await page.waitForSelector('.monitor-chart');
    await shoot(page, 'history', 1900);
    await tab(3); await page.waitForSelector('.xterm-screen');
    await shoot(page, 'terminal');
    await tab(2); await page.waitForSelector('.fm-table');
    const item = page.locator('.fm-pane').last().getByRole('checkbox', { name: /encoder-v6/ });
    await item.check();
    await shoot(page, 'files-en', 1650);
    await page.locator('.fm-pane').last().getByRole('button', { name: 'vision.yaml', exact: true }).click();
    await page.waitForSelector('.code-stage .view-lines');
    const editor = page.getByRole('dialog');
    await editor.getByRole('button', { name: 'Find and replace', exact: true }).click();
    const search = editor.locator('.find-bar input');
    await search.first().fill('batch_size: 32'); await search.last().fill('batch_size: 64');
    await editor.getByRole('button', { name: 'Replace all', exact: true }).click();
    await editor.getByRole('button', { name: 'Review changes', exact: true }).click();
    await editor.waitFor({ state: 'visible' }); await editor.locator('.monaco-diff-editor').waitFor();
    await editor.locator('.monaco-diff-editor .line-insert').first().waitFor();
    await shoot(page, 'editor', 2100);
    await editor.locator('.sheet-buttons button').last().click();
    page.once('dialog', (dialog) => dialog.accept());
    await editor.getByRole('button', { name: 'Discard draft and close' }).click();
    await editor.waitFor({ state: 'hidden' });
    await page.locator('.fm-toolbar').getByRole('button', { name: 'Server relay', exact: true }).click();
    await page.waitForSelector('.relay-dialog');
    await shoot(page, 'relay-en');
    await page.keyboard.press('Escape');
    await openSheet(page, page.locator('.transfer-entry'), '.td-task');
    await shoot(page, 'transfer-en', 800);
    for (let i = 1; i <= 10; i++) {
      await page.evaluate((step) => window.__productTasks.slice(0, 2).forEach((job, k) => {
        window.__fixture.callbacks.onTransferUpdate({ ...job, transferred: job.transferred + Math.round(job.size * step * (k ? .014 : .025)) });
      }), i);
      await shoot(page, null, i === 10 ? 950 : 90, false);
    }
    await page.keyboard.press('Escape');
    await home();
    await page.locator('.home-view-switch button').last().click();
    await page.waitForSelector('.training-chart canvas');
    await shoot(page, 'experiments', 2200);
    await page.getByRole('button', { name: 'Reproducibility', exact: true }).click();
    await page.waitForSelector('.experiment-facts');
    await shoot(page, 'reproducibility', 1700);
    await page.locator('.home-view-switch button').first().click();
    await openSheet(page, page.locator('.sidebar-foot button').last(), '.settings-scroll');
    assert(await page.locator('.material-picker input[value=glass]').isChecked());
    await shoot(page, 'settings-en', 1600);
    await page.keyboard.press('Escape');
    await page.locator('.alert-entry').click();
    await page.getByRole('button', { name: 'Deliveries', exact: true }).click();
    await page.waitForSelector('.delivery-item');
    await page.locator('.delivery-item details summary').first().click();
    await shoot(page, 'deliveries', 1800);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.__fixture.callbacks.onSnapshot({ ...window.__productSamples[0], collectedAt: Date.now(),
        monitoring: { mode: 'headless', effectiveIntervalMs: 10000, alertsManaged: true } });
      window.dispatchEvent(new CustomEvent('sc:workbench', { detail: { serverId: 'fake1' } }));
    });
    await page.locator('.workcenter-context').getByRole('button', { name: /Collector/ }).waitFor();
    await page.locator('.workcenter-context button').click();
    await page.waitForSelector('.source-fields');
    await shoot(page, 'collector');
    await page.keyboard.press('Escape');
    await page.locator('.workcenter-tabs').getByRole('button', { name: 'Experiment workspaces', exact: true }).click();
    await openSheet(page, page.locator('.workspace-card').getByRole('button', { name: 'Edit', exact: true }), '.workspace-form');
    await shoot(page, 'workspace', 1700);
    await page.keyboard.press('Escape');
    await page.locator('.workcenter-tabs').getByRole('button', { name: 'Tasks', exact: true }).click();
    await openSheet(page, page.locator('.jobs .job-header button[aria-haspopup=dialog]').first(), '.job-order li');
    await shoot(page, 'queue', 1900);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__fixture.callbacks.onSnapshot({ ...window.__productSamples[0], collectedAt: Date.now() }));
    await page.locator('.workcenter-tabs').getByRole('button', { name: 'Reminders & rules', exact: true }).click();
    await page.locator('.alert-rules .rule-entry').first().waitFor();
    await page.setViewportSize({ width: viewport.width, height: 1100 });
    assert(await page.locator('.rule-events').evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight));
    await shoot(page, 'reminders');
    await page.locator('.workcenter-tabs').getByRole('button', { name: 'Diagnostics & backup', exact: true }).click();
    await page.locator('.backup-picker input').setInputFiles({
      name: 'server-console-backup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'serverconsole-config', version: 1, state: {
        rules: [{ id: 'capacity' }, { id: 'temperature' }], watches: [{ id: 'free-gpu' }], templates: [{ id: 'logs' }, { id: 'metrics' }],
      }, presentation: { 'sc.lang': 'en', 'sc.density.user': 'default', 'sc.navHidden': '0', 'sc.refreshMs': '10000' } })),
    });
    await page.locator('.backup-panel').getByRole('button', { name: 'Preview', exact: true }).click();
    await page.locator('.backup-preview').waitFor();
    await page.locator('.content').evaluate((node) => { node.scrollTop = 0; });
    assert(await page.locator('.backup-panel').evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight));
    await shoot(page, 'backup');
    await page.evaluate(() => window.__fixture.callbacks.onSnapshot({ ...window.__productSamples[0], collectedAt: Date.now() }));
    await home();
    await page.locator('.nav > button').nth(1).click();
    await page.locator('.pc-out').first().waitFor();
    await page.locator('.pc-history-toggle').click();
    await page.locator('.pc-history-cmd').first().waitFor();
    await shoot(page, 'commands');
    await page.keyboard.press('Escape');
    await home();
    await page.setViewportSize({ width: 940, height: 890 });
    await shoot(page, 'workbench-narrow');
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(errors);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') });
    throw error;
  } finally { if (page && !page.isClosed()) await page.close(); }
}

async function main() {
  await rendererSession(capture);
  const { width, height } = viewport;
  const pixels = await Promise.all(frames.map((png) => sharp(png).removeAlpha().raw().toBuffer()));
  await sharp(Buffer.concat(pixels), { raw: { width, height: height * pixels.length, pageHeight: height, channels: 3 } })
    .gif({ loop: 0, delay: delays, effort: 7, colours: 96, dither: 0 }).toFile(gif);
  // A release capture refreshes both previews from the same renderer frames.
  if (publish || process.env.SC_FFMPEG) {
    const { execFileSync } = require('node:child_process');
    const movie = path.join(artifacts, 'demo/workflow.webm');
    // Encode the movie from full-color source frames. Keep the last frame
    // until the end of its requested duration in the concat timeline.
    const manifest = path.join(output, 'workflow.ffconcat');
    const sequence = frames.map((frame, i) => {
      const name = 'screen-' + i + '.png';
      fs.writeFileSync(path.join(output, name), frame);
      return 'file ' + name + '\nduration ' + (delays[i] / 1000).toFixed(3);
    });
    fs.writeFileSync(manifest, ['ffconcat version 1.0', ...sequence, 'file screen-' + (frames.length - 1) + '.png', ''].join('\n'));
    execFileSync(process.env.SC_FFMPEG || 'ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', manifest, '-r', '25',
      '-pix_fmt', 'yuv420p', '-c:v', 'libvpx-vp9', '-row-mt', '1', '-threads', '4', '-cpu-used', '5', '-crf', '22',
      '-b:v', '0', '-an', movie], { windowsHide: true });
    execFileSync(process.env.SC_FFMPEG || 'ffmpeg', ['-v', 'error', '-xerror', '-i', movie, '-f', 'null', '-'], { windowsHide: true });
  }
  const info = await sharp(gif, { animated: true }).metadata();
  assert.equal(info.pages, frames.length);
  assert.equal(info.pageHeight, height);
  const receipt = { at: new Date().toISOString(), version: require('../package.json').version, scope: 'production renderer with simulated data', scenes,
    frames: info.pages, seconds: delays.reduce((a,b) => a + b, 0) / 1000, bytes: fs.statSync(gif).size, errors };
  fs.writeFileSync(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(receipt);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
