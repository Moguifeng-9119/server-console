import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WorkbenchManager } from '../electron/workbench.cjs';
import { inUse } from '../electron/server-lifecycle.cjs';

const paths = [];
afterEach(() => { for (const dir of paths.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const draft = { name: 'run-1', time: '02:30:00', cwd: '~', partition: 'compute', gpus: '2', command: 'python train.py' };
const submitted = '2026-09-18T22:15:00';
const ok = (stdout) => ({ code: 0, stdout });
const receipt = (result, code = 0) => ok('__SC_SUBMIT__alice|' + submitted + '\n' + result + '\n\n__SC_RC__' + code + '\n');
const rows = (...items) => ok(['__SC_USER__alice', ...items].join('\n') + '\n');
const row = (state, comment, exit = '', id = '123', owner = 'alice') =>
  [id, owner, state, submitted, 'run-1', ...(exit ? [exit] : []), comment].join('|');
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-slurm-')); paths.push(dir);
  const exec = vi.fn();
  const servers = [{ id: 'a', host: 'one' }, { id: 'b', host: 'two' }];
  const open = () => new WorkbenchManager({ directory: dir, getServers: () => servers, getConnection: async () => ({ exec }) }).init();
  let manager = open();
  const call = (operation, values) => manager.request({ serverId: 'a', operation, ...values });
  const preview = (extra = {}) => call('slurmPreview', { draft: { ...draft, ...extra } });
  const submit = (id) => call('slurmSubmit', { id });
  const poll = () => call('slurmReconcile');
  const start = async () => {
    const { id } = await preview();
    exec.mockResolvedValueOnce(receipt('123;alpha'));
    await submit(id);
    return id;
  };
  return { call, submit, start, preview, poll, exec, servers, dir, get manager() { return manager; },
    restart() { manager.close(); manager = open(); } };
}

describe('Slurm submission and observation', () => {
  it('validates directives server-side and invalidates previews after server edits', async () => {
    const f = setup();
    for (const invalid of [{ name: 'name\n#SBATCH --bad' }, { partition: '-cpu' }, { time: '00:00:00' },
      { gpus: '1,2' }, { command: ' ' }, { cwd: '/tmp\nbad' }, { cwd: 'relative' }, { time: '01:60:00' }]) {
      await expect(f.preview(invalid)).rejects.toThrow();
    }
    const preview = await f.preview({ partition: '', gpus: '0' });
    expect(preview.script).not.toMatch(/--partition|--gpus/);
    await expect(f.call('slurmSubmit', { serverId: 'b', id: preview.id })).rejects.toThrow();
    f.servers[0].host = 'changed'; await expect(f.submit(preview.id)).rejects.toThrow(/expired/);
    expect(f.exec).not.toHaveBeenCalled();
  });

  it('sends exactly the preview through a POSIX pipe and treats user commands as script data', async () => {
    const f = setup(), sh = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/sh.exe') : '/bin/sh';
    const command = "printf '%s\\n' \"a'b\" '$HOME'\n# new line\nprintf ok";
    const preview = await f.preview({ command });
    f.exec.mockImplementationOnce(async (script) => {
      const preamble = 'id() { printf alice; }; sbatch() { test "$1" = --parsable || return 99; cat > captured; printf "456;alpha\\n"; }; HOME=$PWD; ';
      const res = spawnSync(sh, ['-c', preamble + script], { cwd: f.dir, encoding: 'utf8', timeout: 10000 });
      expect(res.status, res.error?.message || res.stderr).toBe(0);
      return ok(res.stdout);
    });
    const result = await f.submit(preview.id);
    expect(result, result.error).toMatchObject({ status: 'submitted', jobId: '456', cluster: 'alpha' });
    const script = fs.readFileSync(path.join(f.dir, 'captured'), 'utf8');
    expect(script).toBe(preview.script);
    expect(script).toContain('#SBATCH --gpus=2\n#SBATCH --comment=sc-' + preview.id);
    const run = spawnSync(sh, ['-c', 'HOME=$PWD; export HOME; sh captured'], { cwd: f.dir, encoding: 'utf8' });
    expect(run.stdout).toBe("a'b\n$HOME\nok");
    expect(fs.readFileSync(f.manager.file, 'utf8')).not.toContain('printf');
  });

  it('keeps one receipt during double clicks, restart, queueing, running and final accounting', async () => {
    const f = setup(), { id } = await f.preview();
    const gate = Promise.withResolvers(); f.exec.mockImplementationOnce(() => gate.promise);
    const first = f.submit(id);
    expect(await f.submit(id)).toMatchObject({ status: 'submitting' });
    expect(inUse('a', { workbench: f.manager })).toBe(true);
    await f.poll(); expect(f.exec).toHaveBeenCalledTimes(1);
    gate.resolve(receipt('123;alpha'));
    expect(await first).toMatchObject({ jobId: '123', status: 'submitted', cluster: 'alpha' });
    f.restart(); await f.submit(id); expect(f.exec).toHaveBeenCalledTimes(1);
    f.exec.mockResolvedValueOnce(rows(row('PENDING', 'sc-' + id)));
    expect((await f.poll()).records[0]).toMatchObject({ jobId: '123', status: 'queued', state: 'PENDING' });
    f.exec.mockResolvedValueOnce(rows(row('RUNNING', 'sc-' + id)));
    await Promise.all([f.manager.slurm.pollAll(), f.poll()]);
    expect((await f.call('slurmRecords')).records[0].status).toBe('running');
    f.exec.mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows(row('COMPLETED', '', '0:0')));
    expect((await f.poll()).records[0]).toMatchObject({ status: 'succeeded', exitCode: 0, signal: 0 });
    expect(f.exec.mock.calls.at(-1)[0]).toContain('--jobs=123');
    expect(inUse('a', { workbench: f.manager })).toBe(false);
    expect(f.exec).toHaveBeenCalledTimes(5);
  });

  it('recovers a lost acknowledgement by unique marker and never repeats sbatch', async () => {
    const f = setup(), { id } = await f.preview();
    f.exec.mockRejectedValueOnce(new Error('SSH interrupted token=private'));
    const response = await f.submit(id); expect(response.status).toBe('unknown'); expect(response.error).not.toContain('private');
    f.restart(); await f.submit(id);
    f.exec.mockResolvedValueOnce(rows(row('RUNNING', 'sc-other'), row('RUNNING', 'sc-' + id, '', '123', 'bob')))
      .mockResolvedValueOnce(rows(row('COMPLETED', '', '0:0')));
    expect((await f.poll()).records[0].status).toBe('unknown');
    expect(f.exec.mock.calls.at(-1)[0]).toContain('--starttime=now-7days');
    f.exec.mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows(row('FAILED', 'sc-' + id, '7:0')));
    expect((await f.poll()).records[0]).toMatchObject({ status: 'failed', jobId: '123', exitCode: 7 });
    expect(f.exec.mock.calls.filter(([cmd]) => cmd.includes('sbatch --parsable'))).toHaveLength(1);
  });

  it('does not turn an unavailable accounting database or a reused ID into success', async () => {
    const f = setup(); const id = await f.start();
    f.exec.mockResolvedValueOnce(rows()).mockResolvedValueOnce({ code: 1, stderr: 'accounting disabled' });
    const failure = await f.poll(); expect(failure.error).toContain('disabled'); expect(failure.records[0].status).toBe('unknown');
    f.exec.mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows(row('COMPLETED', '', '0:0').replace('22:15', '00:15')));
    expect((await f.poll()).records[0].status).toBe('unknown');
    await expect(f.call('slurmDismiss', { id })).rejects.toThrow();
    expect((await f.call('slurmDismiss', { id, confirm: true })).status).toBe('dismissed');
    expect(inUse('a', { workbench: f.manager })).toBe(false);
  });

  it('persists before sending, reports a rejection and keeps the receipt when the final write fails', async () => {
    const f = setup(), original = f.manager.persist.bind(f.manager);
    const persist = vi.spyOn(f.manager, 'persist');
    persist.mockImplementationOnce(() => { throw new Error('disk full'); });
    await expect(f.submit((await f.preview()).id)).rejects.toThrow('disk full');
    expect(f.exec).not.toHaveBeenCalled();
    f.exec.mockResolvedValueOnce(receipt('sbatch: invalid partition', 1));
    expect(await f.submit((await f.preview()).id)).toMatchObject({ status: 'failed', state: 'REJECTED' });
    persist.mockImplementationOnce(original).mockImplementationOnce(() => { throw new Error('full'); });
    const { id } = await f.preview();
    f.exec.mockResolvedValueOnce(receipt('123'));
    await expect(f.submit(id)).rejects.toThrow('full');
    expect(await f.submit(id)).toMatchObject({ stateError: 'full', jobId: '123' });
    f.exec.mockResolvedValueOnce(rows(row('RUNNING', 'sc-' + id)));
    await f.poll(); f.restart();
    expect((await f.call('slurmRecords')).records[0]).toMatchObject({ jobId: '123', status: 'running' });
    expect(f.exec).toHaveBeenCalledTimes(3);
  });
});

describe('Slurm cancellation', () => {
  it('rejects foreign, array and changed jobs before issuing scancel', async () => {
    const f = setup();
    const review = (jobId) => f.call('slurmCancelReview', { jobId });
    for (const bad of ['123_4', '1; echo', '0', 12, '12+3']) await expect(review(bad)).rejects.toThrow();
    expect(f.exec).not.toHaveBeenCalled();
    f.exec.mockResolvedValueOnce(rows(row('RUNNING', 'note', '', '123', 'bob')));
    await expect(review('123')).rejects.toThrow(/account/);
    f.exec.mockResolvedValueOnce(rows(row('RUNNING', 'old'))).mockResolvedValueOnce(rows(row('RUNNING', 'new')));
    const { token } = await review('123');
    await expect(f.call('slurmCancel', { token })).rejects.toThrow(/changed/);
    await expect(f.call('slurmCancel', { token })).rejects.toThrow(/expired/);
    expect(f.exec.mock.calls.some(([cmd]) => cmd.includes('scancel'))).toBe(false);
  });

  it('confirms job identity twice and keeps tracking a cancel request until accounting confirms it', async () => {
    const f = setup(), id = await f.start();
    const active = rows(row('RUNNING', 'sc-' + id));
    f.exec.mockResolvedValueOnce(active).mockResolvedValueOnce(active).mockResolvedValueOnce(ok(''));
    const review = await f.call('slurmCancelReview', { jobId: '123' });
    expect(review.owner).toBe('alice');
    expect(await f.call('slurmCancel', { token: review.token })).toEqual({ requested: true, jobId: '123' });
    expect(f.exec.mock.calls.at(-1)[0]).toContain('scancel --user="$owner" 123');
    expect((await f.call('slurmRecords')).records[0]).toMatchObject({ status: 'running', cancellation: 'requested' });
    f.exec.mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows(row('CANCELLED by 101', 'sc-' + id, '0:15')));
    expect((await f.poll()).records[0]).toMatchObject({ status: 'cancelled', signal: 15 });
  });
});
