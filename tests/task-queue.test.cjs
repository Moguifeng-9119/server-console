import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkbenchManager } from '../electron/workbench.cjs';
import { inUse } from '../electron/server-lifecycle.cjs';

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const ok = (stdout) => ({ code: 0, stdout });
function setup() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-queue-')); dirs.push(directory);
  const events = [], launches = [];
  const answer = { state: '__PENDING__', before: null, after: null };
  const exec = vi.fn(async (command) => {
    if (command.startsWith('if test -f')) return answer.before ? answer.before() : ok(answer.state);
    if (command.includes('__STOPPED__')) return ok('__STOPPED__');
    launches.push(command);
    return answer.after ? answer.after() : ok('nohup');
  });
  const create = () => new WorkbenchManager({ directory, getServers: () => [{ id: 'a' }, { id: 'b' }],
    getConnection: () => ({ exec }), onEvent: (e) => events.push(e) }).init();
  let manager = create();
  const save = (id, extra = {}) => manager.request({ serverId: 'a', operation: 'taskSave', name: id, id, command: 'train ' + id, ...extra });
  const status = () => manager.queue.list('a');
  const change = (action, fields = {}) => manager.request({ serverId: 'a', operation: 'queueChange', action, revision: status().revision, ...fields });
  const run = async () => { await change('run'); await manager.queue.tick('a'); };
  const enqueue = async (...ids) => { for (const id of ids) await save(id); await change('add', { ids }); };
  return { get manager() { return manager; }, restart() { manager.close(); manager = create(); }, answer, events, launches, save, status, change, run, enqueue };
}
describe('personal per-server queue', () => {
  it('saves and reorders offline without opening an SSH connection, validates schedule and command fields', async () => {
    const f = setup(); const connect = vi.spyOn(f.manager, 'getConnection');
    await f.enqueue('one', 'two');
    await f.change('down', { id: 'one' });
    await f.manager.request({ operation: 'queueSnapshot', serverId: 'a' });
    expect(connect).not.toHaveBeenCalled();
    for (const extra of [{ command: 'a'.repeat(65537) }, { command: 'abc\0' }, { gpu: '2'.repeat(2049) },
      { cwd: '/bad\npath' }, { cwd: 'relative' }, { schedule: { enabled: true, start: '00:00', end: '02:00', days: [] } }]) {
      await expect(f.save('invalid', extra)).rejects.toThrow();
    }
    expect(f.manager.data.tasks).toHaveLength(2);
  });
  it('rejects out-of-range exit markers without advancing', async () => {
    const f = setup(); await f.enqueue('one', 'two'); await f.run();
    f.answer.state = '256'; await f.manager.queue.tickAll();
    expect(f.manager.task('one').status).toBe('unknown');
    expect(f.launches).toHaveLength(1);
    expect(f.status().ids).toEqual(['one', 'two']);
  });
  it('starts only on request and launches each saved card once across restarts', async () => {
    const f = setup(); await f.enqueue('one', 'two');
    await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(0);
    expect(inUse('a', { workbench: f.manager })).toBe(true);
    f.restart(); await f.run(); expect(f.launches).toHaveLength(1);
    const id = f.manager.task('one').remoteId;
    f.restart(); await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(1);
    expect(f.manager.task('one')).toMatchObject({ status: 'running', remoteId: id });
    f.answer.state = '0';
    await Promise.all([f.manager.queue.tickAll(), f.manager.queue.tick('a'), f.manager.queue.tickAll()]);
    expect(f.events).toHaveLength(1); expect(f.launches).toHaveLength(2);
    expect(f.manager.task('two').remoteId).not.toBe(id);
    await f.manager.queue.tickAll();
    expect(f.status()).toMatchObject({ ids: [], paused: true });
    expect(f.events).toHaveLength(2); expect(f.launches).toHaveLength(2);
  });
  it('can wait behind an already-running task, then pauses on non-zero exit', async () => {
    const f = setup(); await f.save('manual'); await f.manager.startTask('manual'); await f.save('next');
    await f.change('add', { ids: ['manual', 'next'] }); f.answer.state = '7'; await f.run();
    expect(f.status()).toMatchObject({ paused: true, reason: 'failed', ids: ['next'] });
    f.restart(); await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(1);
    await f.run(); expect(f.launches).toHaveLength(2);
  });
  it('continues after a failure only under the selected policy, always pauses on a manual stop', async () => {
    const f = setup(); await f.enqueue('one', 'two', 'three'); await f.change('policy', { stopOnFailure: false });
    await f.run(); f.answer.state = '2'; await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(2);
    await f.manager.killTask('two'); await f.manager.queue.tickAll();
    expect(f.status()).toMatchObject({ ids: ['three'], paused: true, reason: 'stopped' });
  });
  it('guards stale edits, duplicates, schedules, manual launches, deletion and host changes', async () => {
    const f = setup(); await f.enqueue('one', 'two', 'three');
    await expect(f.change('run', { revision: 0 })).rejects.toThrow(/changed/);
    await expect(f.save('one')).rejects.toThrow(/queue/);
    await expect(f.manager.request({ operation: 'taskDelete', id: 'two', serverId: 'a' })).rejects.toThrow(/queue/);
    await expect(f.manager.startTask('three')).rejects.toThrow(/queue/);
    await expect(f.change('add', { id: 'one' })).rejects.toThrow();
    await f.save('scheduled', { schedule: { start: '00:00', end: '12:00' } });
    await expect(f.change('add', { id: 'scheduled' })).rejects.toThrow();
    await f.save('other', { serverId: 'b' }); await expect(f.change('add', { id: 'other' })).rejects.toThrow();
    await f.change('down', { id: 'one' }); await f.change('remove', { id: 'three' }); await f.run();
    expect(f.manager.task('two').remoteId).toBeTruthy(); expect(f.manager.task('one').remoteId).toBeUndefined();
    await expect(f.change('up', { id: 'one' })).rejects.toThrow();
    await expect(f.change('remove', { id: 'two' })).rejects.toThrow();
    await f.change('pause'); await f.change('remove', { id: 'two' });
    expect(f.manager.task('two').status).toBe('starting');
    expect(f.status().ids).toEqual(['one']);
  });
  it('reconciles an unacknowledged launch and SSH interruption without duplicate starts', async () => {
    const f = setup(); await f.enqueue('lost', 'next');
    f.answer.after = () => { throw new Error('connection dropped'); }; await f.run();
    expect(f.status().error).toContain('dropped'); expect(f.manager.task('lost').status).toBe('unknown');
    f.restart(); f.answer.before = () => { throw new Error('offline'); };
    await f.manager.queue.tickAll(); expect(f.status().error).toContain('offline');
    f.answer.before = null; f.answer.after = null; f.answer.state = '__UNKNOWN__'; await f.manager.queue.tickAll();
    expect(f.launches).toHaveLength(1); expect(f.status().ids[0]).toBe('lost');
    f.answer.state = '0'; await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(2);
  });
  it('does not start the next task after a pause during an outstanding probe', async () => {
    const f = setup(); await f.enqueue('one', 'two'); await f.run();
    const probe = Promise.withResolvers(); f.answer.before = () => probe.promise;
    const tick = f.manager.queue.tickAll(); await f.change('pause'); probe.resolve(ok('0')); await tick;
    expect(f.launches).toHaveLength(1); expect(f.status().paused).toBe(true);
    await f.run(); expect(f.launches).toHaveLength(2);
  });
  it('rolls back failed writes before launch and blocks progress if completion cannot persist', async () => {
    const f = setup(); await f.save('one'); const persist = vi.spyOn(f.manager, 'persist');
    persist.mockImplementationOnce(() => { throw new Error('full'); });
    await expect(f.change('add', { id: 'one' })).rejects.toThrow('full');
    expect(f.status().ids).toEqual([]); await f.save('two'); await f.change('add', { ids: ['one', 'two'] });
    await f.run(); f.answer.state = '0';
    persist.mockImplementationOnce(() => { throw new Error('disk full'); });
    await f.manager.queue.tickAll(); expect(f.status().error).toContain('disk full'); expect(f.launches).toHaveLength(1);
    await f.manager.queue.tickAll(); expect(f.launches).toHaveLength(2); expect(f.events).toHaveLength(1);
  });
});
