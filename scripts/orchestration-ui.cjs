const { rendererSession } = require('./renderer-session.cjs');
const { installFixture, emitSamples } = require('./renderer-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(__dirname, '../test-artifacts/orchestration');
fs.mkdirSync(out, { recursive: true });

function jobs() {
  const host = 'fake1';
  const tasks = ['Encoder', 'Evaluate', 'Publish'].map((name, i) => ({
    name, id: 'task' + i, serverId: host, status: 'saved', cwd: '/home/lab/vision', gpu: '0', command: 'python ' + name.toLowerCase() + '.py --config vision.yaml',
  }));
  const queue = { ids: ['task0', 'task1'], tasks, paused: true, revision: 1, stopOnFailure: true, busy: false };
  const state = window.__jobs = { queue, calls: [], records: [], rejected: false };
  window.api = new Proxy(window.api, { get: (target, key) => {
    if (key !== 'workbenchRequest') return target[key];
    return async (req) => {
      state.calls.push(req);
      let data = [];
      if (req.operation === 'system') data = { filesystems: [], disks: [], networks: [], inodes: [], at: Date.now(), capabilities: {}, platform: 'Linux' };
      if (req.operation === 'notificationGet') data = { enabled: false, types: ['training-anomaly'] };
      if (req.operation === 'backupImport' && !req.apply) data = { applied: false, workspaces: 12, servers: 10 };
      if (req.operation === 'watchList') data = [{ id: 'w1', model: 'H100', minFreeGiB: 60, durationSeconds: 30, enabled: true }];
      if (req.operation === 'queueSnapshot') data = req.serverId === host ? queue : { ids: [], tasks: [], paused: true, revision: 0 };
      if (req.operation === 'queueSnapshot' && state.invalid) data = {};
      if (req.operation === 'taskSave') {
        data = { ...req, status: 'saved' }; tasks.push(data);
      }
      if (req.operation === 'queueChange') {
        if (state.rejected || req.revision !== queue.revision) return { ok: false, error: 'Stale queue' };
        if (req.action === 'add') queue.ids.push(req.id);
        if (req.action === 'remove') queue.ids.splice(queue.ids.indexOf(req.id), 1);
        if (req.action === 'policy') queue.stopOnFailure = req.stopOnFailure;
        if (['up', 'down'].includes(req.action)) {
          const index = queue.ids.indexOf(req.id), dest = index + (req.action === 'up' ? -1 : 1);
          [queue.ids[dest], queue.ids[index]] = [queue.ids[index], queue.ids[dest]];
        }
        if (req.action === 'run') {
          queue.paused = false;
          Object.assign(tasks.find((t) => t.id === queue.ids[0]), { status: 'running', remoteId: 'run' });
        }
        if (req.action === 'pause') queue.paused = true;
        queue.revision++; data = queue;
      }
      if (req.operation === 'slurmJobs' && state.holdList) await state.holdList;
      if (req.operation === 'slurmJobs') data = { available: true, jobs: [{ id: '2157', name: 'train', user: 'lab', state: 'RUNNING', elapsed: '01:45', nodes: '1', reason: 'A100' }] };
      if (req.operation === 'slurmRecords') data = { records: state.records };
      if (req.operation === 'slurmPreview') data = { id: 'preview', script: '#!/bin/sh\n#SBATCH --job-name=' + req.draft.name +
        '\n#SBATCH --time=' + req.draft.time + '\n#SBATCH --gpus=' + req.draft.gpus + '\n' + req.draft.command };
      if (req.operation === 'slurmSubmit') {
        data = { id: req.id, updatedAt: Date.now(), jobId: '3021', status: 'submitted', name: 'encoder', owner: 'lab' };
        state.records.push(data);
      }
      if (req.operation === 'slurmCancelReview') data = { jobId: req.jobId, name: 'train', submitted: '2026-10-20T12:00:00', owner: 'lab', token: 'review' };
      if (req.operation === 'slurmCancel') data = { requested: true, jobId: '2157' };
      return { ok: true, data: structuredClone(data) };
    };
  } });
}

const checks = [], errors = [];
const pass = (text) => { checks.push(text); console.log('PASS', text); };
async function run(browser, url) {
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'de', 'fr', 'es', 'ja', 'ko', 'ru', 'pt-BR']) {
    const strings = require('../src/i18n/locales/' + locale + '.json');
    const page = await browser.newPage({ viewport: { width: 1050, height: 718 }, locale, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text().slice(0, 150)); });
    const drawer = page.locator('.sheet[role=dialog]');
    const btn = (name, root = page) => root.getByRole('button', { name, exact: true });
    const calls = (operation) => page.evaluate((operation) => window.__jobs.calls.filter((c) => c.operation === operation), operation);
    const testFits = async () => {
      const split = drawer.getByRole('separator'); await split.focus(); await page.keyboard.press('Home');
      await page.waitForFunction(() => document.querySelector('.sheet[role=dialog]')?.clientWidth <= 380);
      const clipped = await drawer.evaluate((root) => [root, ...root.querySelectorAll('.sheet-body,.sheet-header,.job-header,.job-order li,.job-policy,.workcenter-form,.workcenter-actions,.workspace-form,.source-fields,.source-actions,button,pre')]
        .filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className + el.textContent.slice(0, 50)));
      assert.deepEqual(clipped, []);
    };
    const close = async () => { await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' }); };
    try {
      await page.addInitScript(installFixture, locale); await page.addInitScript(jobs);
      await page.goto(url, { timeout: 30000 }); await emitSamples(page);
      await page.locator('.resource-card').first().waitFor();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('sc:workbench', { detail: { serverId: 'fake1' } })));
      await btn(strings.features.workspaces, page.locator('.workcenter-tabs')).click();
      await page.locator('.workspace-intro button').click();
      await page.waitForFunction(() => document.querySelector('.workspace-form [name=cwd]')?.value === '/home/demo');
      await testFits();
      await drawer.locator('[name=name]').fill('Test'); await drawer.locator('[name=name]').fill('');
      await close();
      await btn(strings.features.tasks, page.locator('.workcenter-tabs')).click();
      const cards = page.locator('.task-card');
      await cards.last().waitFor();
      if (locale === 'en') {
        const tasks = page.locator('.jobs.card');
        await tasks.locator('summary').click();
        await btn(strings.features.saveTask).click();
        await tasks.locator('[role=alert]').first().waitFor();
        assert.equal((await calls('taskSave')).length, 0);
        await tasks.locator('[name=name]').fill('Queue me'); await tasks.locator('textarea').fill('python train.py');
        await tasks.locator('input[type=checkbox]').check();
        for (const day of await tasks.locator('.day-picker button').all()) await day.click();
        assert(await btn(strings.features.saveTask).isDisabled());
        await tasks.locator('.day-picker button').first().click(); await btn(strings.features.saveTask).click();
        await cards.filter({ hasText: 'Queue me' }).waitFor();
        assert.deepEqual((await calls('taskSave'))[0].schedule.days, [0]);
        assert.equal(await btn(strings.queue.add, cards.filter({ hasText: 'Queue me' })).count(), 0);
        await tasks.locator('summary').click();
        await btn(strings.queue.add, cards.filter({ hasText: 'Publish' })).click();
        await tasks.locator('.job-count').getByText('3', { exact: true }).waitFor();
        pass('invalid input and no weekdays block submission, scheduled work remains independent');
      }
      const trigger = page.locator('.job-header button[aria-haspopup=dialog]').first();
      await trigger.click(); await drawer.getByText('Encoder', { exact: true }).waitFor();
      if (locale === 'en') {
        await btn(strings.queue.down, drawer).first().click();
        await drawer.locator('li').first().getByText('Evaluate', { exact: true }).waitFor();
        await drawer.getByRole('checkbox').uncheck();
        assert.equal(await page.evaluate(() => window.__jobs.queue.stopOnFailure), false);
        await page.evaluate(() => { window.__jobs.rejected = true; });
        await btn(strings.queue.run, drawer).click();
        await drawer.getByText(/Stale queue/).waitFor();
        await page.evaluate(() => { window.__jobs.rejected = false; });
        await btn(strings.queue.run, drawer).click(); await btn(strings.queue.pause, drawer).waitFor();
        assert(await btn(strings.queue.detach, drawer).isDisabled());
        await btn(strings.queue.pause, drawer).click(); await btn(strings.queue.detach, drawer).click();
        assert.equal((await calls('taskStop')).length, 0);
        assert.deepEqual(await page.evaluate(() => window.__jobs.queue.ids), ['task0', 'task2']);
        pass('optimistic revision conflicts, order changes, retry, pause and detach never request a kill');
      }
      if (locale === 'zh-CN') await page.screenshot({ path: path.join(out, 'queue.png') });
      await testFits(); await close();
      if (locale === 'en') {
        assert(await trigger.evaluate((el) => el === document.activeElement));
        const server = page.locator('.workcenter-heading select');
        await page.evaluate(() => { window.__jobs.invalid = true; });
        await server.selectOption('fake2'); await cards.first().waitFor({ state: 'hidden' });
        await page.getByText(strings.queue.unavailable, { exact: false }).waitFor();
        await page.evaluate(() => { window.__jobs.invalid = false; });
        pass('an incomplete queue response shows an error without breaking navigation');
        await server.selectOption('fake1'); await cards.first().waitFor();
        pass('drawer restores focus, host switch selects the matching queue');
      }
      if (locale === 'en') await page.evaluate(() => {
        const state = window.__jobs;
        state.records.push({ id: 'before', updatedAt: Date.now(), jobId: '1998', status: 'succeeded', name: 'Cached experiment' });
        state.holdList = new Promise((resolve) => { state.release = resolve; });
      });
      await btn(strings.features.slurm, page.locator('.workcenter-tabs')).click();
      if (locale === 'en') {
        await page.getByText('Cached experiment', { exact: true }).waitFor();
        assert(await btn('1998').isDisabled());
        await page.evaluate(() => window.__jobs.release());
        pass('local Slurm receipts remain readable while the remote query is pending');
        await btn('2157').waitFor();
        const card = page.locator('#slurm-jobs');
        await page.mouse.move(1, 1);
        const box = await card.boundingBox();
        assert(box);
        await page.mouse.move(box.x + 24, box.y + box.height - 1);
        const positions = await card.evaluate(async (node) => {
          const samples = [];
          for (let frame = 0; frame < 10; frame++) {
            await new Promise(requestAnimationFrame);
            samples.push(node.querySelector('td button').getBoundingClientRect().top);
          }
          return samples;
        });
        assert(Math.max(...positions) - Math.min(...positions) < 1);
        pass('hovering at the edge of a job card leaves its controls stationary');
      }
      await btn(strings.slurm.new).click();
      await drawer.locator('[name=name]').fill('encoder');
      await drawer.locator('[name=command]').fill('python train.py --config vision.yaml');
      await btn(strings.slurm.preview, drawer).click();
      await drawer.getByText(/#SBATCH/).waitFor();
      await drawer.locator('[name=gpus]').fill('4');
      assert.equal(await btn(strings.slurm.submit, drawer).count(), 0);
      await btn(strings.slurm.preview, drawer).click(); await drawer.getByText(/gpus=4/).waitFor();
      if (locale === 'zh-CN') await page.screenshot({ path: path.join(out, 'slurm.png') });
      await testFits();
      if (locale === 'en') {
        await btn(strings.slurm.submit, drawer).click(); await page.getByText(strings.slurm.submitted).waitFor();
        assert.equal((await calls('slurmSubmit')).length, 1);
        await btn('2157').click(); await btn(strings.slurm.cancel).click();
        await btn(strings.slurm.keep).click(); assert.equal((await calls('slurmCancel')).length, 0);
        await btn(strings.slurm.cancel).click(); await btn(strings.slurm.cancelConfirm).click();
        await page.getByText(/2157 .*Cancellation requested/).waitFor();
        assert.equal((await calls('slurmCancel'))[0].token, 'review');
        pass('editing invalidates preview, submit is explicit, job cancellation requires two steps');
      } else await close();
      await page.setViewportSize({ width: 900, height: 600 });
      const tabs = page.locator('.workcenter-tabs');
      await btn(strings.features.rulesAndWatches, tabs).click();
      await page.locator('.alert-rules .rule-entry').waitFor();
      await page.locator('.alert-rules [name=metric]').selectOption('occupiedIdle');
      const checkPanel = async () => {
        const clipped = await page.locator('.workcenter').evaluate((root) => [root,
          ...root.querySelectorAll('fieldset,.card,.workcenter-form,.workcenter-tabs,button,.rule-entry,.backup-name,.backup-preview,dl,dt')]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis')
          .map((el) => el.className + el.textContent.slice(0, 50)));
        assert.deepEqual(clipped, []);
      };
      await checkPanel();
      await btn(strings.features.tools, tabs).click();
      await page.locator('.backup-picker input').setInputFiles({ name: 'abc'.repeat(65) + '.json',
        mimeType: 'application/json', buffer: Buffer.from('{"format":"serverconsole-config","version":1}') });
      await btn(strings.features.preview, page.locator('.backup-panel')).click();
      await page.locator('.backup-preview').waitFor();
      await checkPanel();
      pass(locale + ' workspace, task and Slurm drawers at minimum width, reminders and backup counts');
    } catch (error) {
      console.error(locale, errors); await page.screenshot({ path: path.join(out, 'failure-' + locale + '.png') }); throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify({ checks, errors }, null, 2));
}
rendererSession(run).catch((error) => { console.error(error); process.exitCode = 1; });
