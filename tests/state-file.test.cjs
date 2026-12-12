import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StateFile, validWorkbench, validSyncRuns } from '../electron/state-file.cjs';
import { WorkbenchManager } from '../electron/workbench.cjs';
import { ProductivityManager } from '../electron/productivity.cjs';
import { DevSyncManager } from '../electron/devsync.cjs';
import { TransferManager } from '../electron/transfer.cjs';
import { CommandHistory } from '../electron/cmdhistory.cjs';
import { SyncPlanner } from '../electron/sync-planner.cjs';

let directory;
const close = [];
const file = (name) => path.join(directory, name);
const getServers = () => [{ id: 'a', host: 'alpha' }];
const getConnection = vi.fn(() => { throw new Error('Remote operation not expected'); });
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-store-'));
  getConnection.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const end of close.splice(0).reverse()) end();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('desktop state recovery', () => {
  it('keeps exact originals for malformed workspace data and invalid import receipts', () => {
    const valid = { id: 'demo', name: 'Lab', serverId: 'a', cwd: '/home/demo' };
    for (const invalid of [{ workspaces: [valid, valid] }, { workspaces: [{ ...valid, name: {} }] },
      { workspaces: [{ ...valid, logPath: [] }] }, { workspaces: [{ ...valid, remotePort: 'invalid' }] },
      { importResults: [{ operationId: 'bad', status: 'failed', at: 10, error: {} }] }]) {
      const raw = JSON.stringify({ version: 1, ...invalid });
      fs.writeFileSync(file('productivity.json'), raw);
      const productivity = new ProductivityManager({ directory, getServers, getConnection }).init();
      expect(productivity.data.workspaces).toEqual([]);
      expect(fs.readFileSync(file(productivity.stateFile.warning.backup), 'utf8')).toBe(raw);
    }
  });
  it('isolates exact invalid bytes and never returns commands or credentials in a warning', async () => {
    const original = Buffer.concat([Buffer.from('{"tasks":[{"command":"private-fixture'), Buffer.from([255])]);
    fs.writeFileSync(file('workbench.json'), original);
    const workbench = new WorkbenchManager({ directory, getServers, getConnection }).init();
    const warning = workbench.stateFile.warning;
    expect(warning).toMatchObject({ file: 'workbench.json', locked: false });
    expect(JSON.stringify(warning)).not.toContain('private-fixture');
    expect(fs.readFileSync(file(warning.backup))).toEqual(original);
    if (process.platform !== 'win32') expect(fs.statSync(file(warning.backup)).mode & 0o077).toBe(0);
    await workbench.recoverLaunches();
    expect(getConnection).not.toHaveBeenCalled();
    await workbench.request({ operation: 'taskSave', id: 'fresh', name: 'Next', command: 'pwd', serverId: 'a' });
    workbench.close();
    const next = new WorkbenchManager({ directory, getServers, getConnection }).init();
    expect(next.data.tasks.map((item) => item.id)).toEqual(['fresh']);
    expect(next.stateFile.warning).toBeUndefined();
    next.close();
    expect(fs.readFileSync(file(warning.backup))).toEqual(original);
  });

  it('does not downgrade newer files or overwrite a file it cannot preserve', async () => {
    const newer = JSON.stringify({ version: 2, workspaces: [] });
    fs.writeFileSync(file('productivity.json'), newer);
    const productivity = new ProductivityManager({ directory, getServers, getConnection }).init();
    expect(productivity.stateFile.warning.locked).toBe(true);
    expect(() => productivity.commit({ ...productivity.data, workspaces: [] })).toThrow(/read-only/);
    await expect(productivity.backupImport(productivity.backupExport(), true)).rejects.toThrow(/read-only/);
    expect(fs.readFileSync(file('productivity.json'), 'utf8')).toBe(newer);
    const target = file('workbench.json');
    fs.writeFileSync(target, '{');
    const mock = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw new Error('Full'); });
    const workbench = new WorkbenchManager({ directory, getServers, getConnection }).init();
    mock.mockRestore();
    expect(workbench.stateFile.warning).toEqual({ file: 'workbench.json', locked: true });
    await expect(workbench.request({ operation: 'taskSave', command: 'pwd', serverId: 'a' })).rejects.toThrow(/read-only/);
    expect(workbench.data.tasks).toHaveLength(0);
    workbench.close();
    expect(fs.readFileSync(target, 'utf8')).toBe('{');
  });

  it('rejects broken queues, ambiguous tasks and incomplete deletion records', () => {
    const task = { serverId: 'a', id: 't', command: 'pwd' };
    const queue = { serverId: 'a', paused: false, stopOnFailure: true, revision: 1, ids: ['t'] };
    expect(validWorkbench({ tasks: [task], queues: [queue] })).toBe(true);
    for (const bad of [{ tasks: [task, task] }, { tasks: [{}] }, { logs: [null] }, { queues: [queue] },
      { queues: [{ ...queue, ids: 't' }] }, { tasks: [task], queues: [{ ...queue, ids: ['t', 't'] }] }]) {
      expect(validWorkbench(bad)).toBe(false);
    }
    expect(validSyncRuns([{ id: '1', status: 'deleting', serverId: 'a', taskIds: [] }])).toBe(false);
  });

  it('isolates each store independently and never starts watchers or copies from malformed arrays', async () => {
    for (const name of ['productivity.json', 'syncpairs.json', 'transfers.json', 'sync-runs.json', 'command-history.json']) {
      fs.writeFileSync(file(name), '[null]');
    }
    const managers = [
      new ProductivityManager({ directory, getServers, getConnection }).init(),
      new DevSyncManager({ storeFile: file('syncpairs.json'), getServers, enqueue: getConnection }).init(),
      new TransferManager({ storeFile: file('transfers.json'), getConn: getConnection }),
      new SyncPlanner({ directory, getServers, getConnection, transfers: { list: () => [] } }),
      new CommandHistory({ file: file('command-history.json') }).init(),
    ];
    close.push(() => managers[0].close(), () => managers[1].stopAll(), () => managers[3].close());
    for (const manager of managers) {
      expect(fs.readFileSync(file(manager.stateFile.warning.backup), 'utf8')).toBe('[null]');
    }
    expect(managers[1].watchers.size).toBe(0);
    expect(managers[2].list()).toEqual([]);
    await managers[3].tick();
    expect(managers[3].list()).toEqual([]);
    expect(getConnection).not.toHaveBeenCalled();
  });

  it('rejects inaccessible folders without replacing them', async () => {
    const target = file('transfers.json');
    fs.mkdirSync(target);
    const manager = new TransferManager({ storeFile: target, getConn: getConnection });
    expect(() => manager.addMany([{ kind: 'upload' }])).toThrow(/read-only/);
    expect(await manager.flush()).toBe(false);
    expect(fs.statSync(target).isDirectory()).toBe(true);
    const missing = new StateFile(file('new.json'));
    expect(missing.load(validWorkbench)).toBeUndefined();
    expect(missing.warning).toBeUndefined();
  });

  it('retains existing sync configuration and command history when saving fails', () => {
    const target = file('syncpairs.json');
    const sync = new DevSyncManager({ storeFile: target, getServers, enqueue: getConnection }).init();
    close.push(() => sync.stopAll());
    const pair = sync.save({ serverId: 'a', localDir: directory, remoteDir: '/tmp', enabled: false });
    fs.mkdirSync(target + '.tmp');
    expect(() => sync.toggle(pair.id, true)).toThrow();
    expect(() => sync.delete(pair.id)).toThrow();
    expect(() => sync.save({ ...pair, remoteDir: '/new' })).toThrow();
    expect(sync.pairs).toEqual([pair]);
    expect(sync.watchers.size).toBe(0);
    const history = new CommandHistory({ file: file('command-history.json') }).init();
    history.record({ command: 'pwd' });
    fs.mkdirSync(history.file + '.tmp');
    expect(() => history.clear()).toThrow();
    expect(history.list()).toMatchObject([{ command: 'pwd' }]);
  });
});
