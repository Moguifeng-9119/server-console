import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WorkbenchManager, normalizeSchedule } from '../electron/workbench.cjs';

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const schedule = { start: '00:00', end: '08:00', enabled: true };
const ok = (stdout) => ({ code: 0, stdout });
function setup() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-recovery-')); dirs.push(directory);
  const events = [];
  const exec = vi.fn(async (command) => {
    if (command.startsWith('date ')) return ok('2026-10-12 02:00');
    if (command.startsWith('if test -f')) return ok('7');
    if (command.includes('__STOPPED__')) return ok('__STOPPED__');
    return ok('nohup');
  });
  const manager = new WorkbenchManager({ directory, getServers: () => [{ id: 'a' }, { id: 'b' }],
    getConnection: () => ({ exec }), onEvent: (event) => events.push(event) }).init();
  const save = (values = {}) => manager.request({ operation: 'taskSave', serverId: 'a', command: 'train --token abc', ...values });
  return { manager, save, exec, events };
}

describe('Workbench recovery and ownership', () => {
  it('restores card and schedule state when local registration fails before SSH', async () => {
    const { manager, save, exec } = setup();
    const card = await save();
    expect(card.name).toBe('Training');
    const persist = vi.spyOn(manager, 'persist').mockImplementationOnce(() => { throw new Error('full'); });
    await expect(manager.startTask(card.id)).rejects.toThrow('full');
    expect(manager.task(card.id).remoteId).toBeUndefined();
    expect(manager.running.has(card.id)).toBe(false);
    manager.researchRequest = async () => { throw new Error('busy'); };
    await expect(manager.startTask(card.id)).rejects.toThrow('busy');
    expect(manager.task(card.id).status).toBe('saved'); expect(exec).not.toHaveBeenCalled();
    persist.mockImplementationOnce(() => { throw new Error('full'); });
    await expect(save({ id: card.id, name: 'bad', schedule })).rejects.toThrow('full');
    await manager.tickSchedules(); expect(exec).not.toHaveBeenCalled();
    manager.researchRequest = null;
    expect((await manager.startTask(card.id)).status).toBe('starting');
  });
  it('only runs the current user-approved schedule after a slow clock query', async () => {
    const { manager, save, exec } = setup();
    const card = await save({ schedule });
    const clock = Promise.withResolvers();
    manager.serverClock = () => clock.promise;
    const tick = manager.tickSchedules();
    await save({ id: card.id, schedule: { ...schedule, enabled: false } });
    clock.resolve({ date: '2026-10-12', minutes: 120 });
    await tick; expect(exec).not.toHaveBeenCalled();
    expect(() => normalizeSchedule({ ...schedule, days: [8] })).toThrow('weekdays');
  });
  it('reserves a manual run inside its window and creates clean identities the next day', async () => {
    const { manager, save, events, exec } = setup(), card = await save({ schedule });
    const started = await manager.startTask(card.id);
    await manager.taskStatus(card.id);
    Object.assign(manager.task(card.id), { runDeleted: true, logMonitoringDisabled: true, logWatcherId: 'past' });
    await manager.tickSchedules();
    expect(exec.mock.calls.filter(([cmd]) => cmd.includes('new-session'))).toHaveLength(1);
    manager.serverClock = async () => ({ date: '2026-10-13', minutes: 120 });
    await manager.tickSchedules(Date.now() + 86400000);
    const next = manager.task(card.id);
    expect(next.remoteId).not.toBe(started.remoteId);
    for (const key of ['runDeleted', 'logMonitoringDisabled', 'logWatcherId', 'completionEventId', 'exitCode']) expect(next[key]).toBeUndefined();
    await manager.taskStatus(card.id);
    expect(new Set(events.filter((e) => e.type === 'task-finished').map((e) => e.id)).size).toBe(2);
  });
  it('coalesces overlapping probes and ignores a late exit after stop', async () => {
    const { manager, save, events, exec } = setup(), card = await save();
    await manager.startTask(card.id);
    const probe = Promise.withResolvers();
    exec.mockImplementationOnce(() => probe.promise);
    const p1 = manager.taskStatus(card.id), p2 = manager.taskStatus(card.id);
    expect(p1).toBe(p2);
    await manager.killTask(card.id); probe.resolve(ok('7'));
    expect((await p2).status).toBe('stopped');
    expect(manager.task(card.id).exitCode).toBeUndefined();
    expect(events.map((e) => e.type)).toEqual(['task-stopped']);
  });
  it('keeps per-server log scope and clears preview, progress and cursor after path changes', async () => {
    const { manager } = setup();
    const input = { operation: 'logSave', serverId: 'a', path: '/first', patterns: ['a.*'] };
    const log = await manager.request(input);
    expect(log.patternMode).toBe('literal');
    Object.assign(manager.data.logs[0], { lastLines: ['old'], progressPoints: [9], cursor: { path: '/first' } });
    expect(await manager.request({ operation: 'logList', serverId: 'b' })).toEqual([]);
    for (const operation of ['logDelete', 'logPoll', 'logSave']) await expect(manager.request({ ...input, id: log.id, serverId: 'b', operation })).rejects.toThrow('another server');
    const edited = await manager.request({ ...input, id: log.id, path: '/second' });
    expect(edited.lastLines).toEqual([]); expect(edited.progressPoints).toEqual([]); expect(edited.cursor).toBeUndefined();
  });
  it.each(['above', 'below'])('recovers occupied-idle alerts from known samples only (%s)', async (direction) => {
    const { manager, events } = setup();
    await manager.request({ operation: 'ruleSave', metric: 'occupiedIdle', direction, threshold: 10, recovery: 70, durationSeconds: 0 });
    const sample = (at, util) => manager.consumeSnapshot({ id: 'a', status: 'online', collectedAt: at,
      gpus: [{ index: 0, util, memTotal: 100, memUsed: 80, procs: [{ user: 'owner' }] }, { index: 1, memUsed: 80, memTotal: 100, util: 100 }] });
    sample(5000, 2); sample(6000, null); sample(3000, 20);
    expect(manager.snapshots.get('a').collectedAt).toBe(6000); expect(events).toHaveLength(1);
    expect(events[0].body).toContain('GPU 0 (owner)'); expect(events[0].body).not.toContain('GPU 1');
    sample(7000, 20);
    expect(events.map((e) => e.type)).toEqual(['rule-triggered', 'rule-recovered']);
  });
});
