import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProductivityManager, redact } from '../electron/productivity.cjs';
import { createRequire } from 'node:module';

const directories = [];
function manager(options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-productivity-')); directories.push(directory);
  const servers = [{ id: 's1', name: 'GPU', host: 'gpu.example', port: 22, username: 'student', password: 'private-pass', authType: 'key', keyPath: 'C:/keys/id_key', privateKey: 'PRIVATE KEY CONTENT' }];
  const exec = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
  const getConnection = vi.fn(() => ({ exec, sftp: async () => ({}) }));
  const instance = new ProductivityManager({ directory, getServers: () => servers, getConnection, ...options }).init();
  return { instance, directory, servers, exec, getConnection };
}
afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });

describe('persisted experiment workspaces', () => {
  it('saves contexts without connecting or launching commands', async () => {
    const { instance, getConnection, directory } = manager();
    const value = await instance.request({ operation: 'workspaceSave', workspace: { serverId: 's1', name: 'Run A', cwd: '/work/run', gpu: '0,1', sessionName: 'training', logPath: '/work/run/log.txt', remotePort: 8888 } });
    expect(value).toMatchObject({ serverId: 's1', cwd: '/work/run', remotePort: 8888 });
    expect(getConnection).not.toHaveBeenCalled();
    const reloaded = new ProductivityManager({ directory, getConnection, getServers: () => [{ id: 's1' }] }).init();
    expect(await reloaded.request({ operation: 'workspaceList' })).toHaveLength(1);
    await reloaded.request({ operation: 'workspaceDelete', id: value.id });
    expect(await reloaded.request({ operation: 'workspaceList' })).toEqual([]);
  });
  it('rejects missing servers, relative paths, and invalid ports', () => {
    const { instance } = manager();
    expect(() => instance.workspaceSave({ serverId: 's2', name: 'x', cwd: '/x' })).toThrow(/server/);
    expect(() => instance.workspaceSave({ serverId: 's1', name: 'x', cwd: '../x' })).toThrow(/absolute/);
    expect(() => instance.workspaceSave({ serverId: 's1', name: 'x', cwd: '/x', localPort: 99999 })).toThrow(/port/);
  });
  it('does not save or delete a workspace through the wrong host context', async () => {
    const { instance, servers } = manager();
    servers.push({ ...servers[0], id: 's2' });
    const workspace = instance.workspaceSave({ serverId: 's1', name: 'Run', cwd: '/run' });
    await expect(instance.request({ operation: 'workspaceSave', serverId: 's2', workspace: { ...workspace, name: 'Incorrect' } })).rejects.toThrow(/different server/);
    await expect(instance.request({ operation: 'workspaceDelete', serverId: 's2', id: workspace.id })).rejects.toThrow(/different server/);
    expect(await instance.request({ operation: 'workspaceList' })).toEqual([workspace]);
  });
  it('checks the same unmodified paths and ports before saving or importing a workspace', async () => {
    const { instance } = manager();
    const config = { id: 'one', serverId: 's1', name: 'Project', cwd: '/home/test' };
    for (const invalid of [{ cwd: '' }, { cwd: '/home/a\0b' }, { cwd: '/' + 'x'.repeat(4096) }, { cwd: ['/'] },
      { logPath: '/bad\0path' }, { remotePort: '0' }, { localPort: 'not-a-number' }, { remotePort: '1e3' }, { remotePort: true }]) {
      const item = { ...config, ...invalid };
      expect(() => instance.workspaceSave(item)).toThrow();
      await expect(instance.backupImport({ ...instance.backupExport(), workspaces: [item] })).rejects.toThrow();
    }
    expect(instance.data.workspaces).toEqual([]);
    expect(instance.workspaceSave({ ...config, localPort: '65535', remotePort: 1 })).toMatchObject({ localPort: 65535, remotePort: 1 });
  });
  it('rejects oversized or duplicated backup sections before any application instead of truncating them', async () => {
    const importState = vi.fn(), { instance } = manager({ importState });
    const backup = instance.backupExport();
    const large = Array.from({ length: 1001 }, (_, i) => ({ id: 's' + i, name: 'Item', host: 'host', serverId: 's1', cwd: '/a' }));
    for (const invalid of [{ workspaces: large }, { servers: large }, { servers: {} }, { state: [] },
      { servers: [...backup.servers, ...backup.servers] }, { state: { templates: [{ id: 'one' }, { id: 'one' }] } }]) {
      await expect(instance.backupImport({ ...backup, ...invalid }, true)).rejects.toThrow();
    }
    expect(importState).not.toHaveBeenCalled();
    expect(instance.data.workspaces).toEqual([]);
  });
});

describe('read-only remote tools', () => {
  it('returns capability-based diagnostics without writes', async () => {
    const { instance, exec } = manager(); exec.mockResolvedValue({ code: 0, stdout: 'ssh=ok\nrsync=available\ntmux=unavailable\nprocfs=available\n', stderr: '' });
    expect(await instance.diagnostics('s1')).toMatchObject({ writesPerformed: false, checks: { ssh: 'ok', rsync: 'available', tmux: 'unavailable', sftp: 'available' } });
    expect(exec.mock.calls[0][0]).not.toMatch(/mkdir|touch|rm /);
  });
  it('reports unavailable Slurm and parses supported jobs', async () => {
    const { instance, exec } = manager(); exec.mockResolvedValueOnce({ code: 0, stdout: '__SC_UNAVAILABLE__', stderr: '' });
    expect(await instance.slurmJobs('s1')).toEqual({ available: false, jobs: [] });
    exec.mockResolvedValueOnce({ code: 0, stdout: '123_4|train|student|RUNNING|1:00|1:00:00|1|gpu-node\n', stderr: '' });
    expect((await instance.slurmJobs('s1')).jobs[0]).toMatchObject({ id: '123_4', state: 'RUNNING' });
  });
  it('rejects injected job IDs and reads the scheduler-declared log path', async () => {
    const { instance, exec } = manager();
    await expect(instance.slurmDetail('s1', '1; rm -rf /')).rejects.toThrow(/ID/);
    expect(exec).not.toHaveBeenCalled();
    exec.mockResolvedValueOnce({ code: 0, stdout: 'JobId=12 JobName=train StdOut=/work/a b/output.log StdErr=/work/a b/error.log', stderr: '' });
    exec.mockResolvedValueOnce({ code: 0, stdout: 'step 10 loss 0.2', stderr: '' });
    expect(await instance.slurmLog('s1', '12')).toMatchObject({ path: '/work/a b/output.log', text: 'step 10 loss 0.2' });
    expect(exec.mock.calls[1][0]).toBe("tail -c 131072 -- '/work/a b/output.log'");
  });
  it('does not present failed remote commands as successful results', async () => {
    const { instance, exec } = manager(); exec.mockResolvedValue({ code: 1, stdout: '', stderr: 'permission denied token=superprivate' });
    await expect(instance.slurmJobs('s1')).rejects.toThrow('permission denied token=[REDACTED]');
  });
});

describe('credential-free configuration migration', () => {
  it('excludes orphan records from a portable backup without deleting them locally', async () => {
    const rules = [{ id: 'global', metric: 'offline' }, { id: 'local', serverId: 's1', metric: 'offline' }];
    const { instance, servers } = manager({ exportState: () => ({ rules }) });
    instance.workspaceSave({ serverId: 's1', name: 'Run A', cwd: '/work' });
    servers.length = 0;
    const backup = instance.backupExport();
    expect(backup).toMatchObject({ omittedUnlinked: 2, workspaces: [], state: { rules: [rules[0]] } });
    await expect(instance.backupImport(backup)).resolves.toMatchObject({ applied: false });
    expect(instance.data.workspaces).toHaveLength(1); expect(rules).toHaveLength(2);
  });
  it('never recovers an unrelated pending import when a second import is requested', async () => {
    const { instance } = manager();
    instance.importTransaction.begin('earlier');
    const journal = fs.readFileSync(instance.importTransaction.file);
    await expect(instance.request({ operation: 'backupImport', apply: true, backup: instance.backupExport() })).rejects.toThrow(/recovery/);
    expect(fs.readFileSync(instance.importTransaction.file)).toEqual(journal);
    expect(fs.existsSync(instance.file)).toBe(false);
  });
  it('protects a corrupt original outside the recovery journal before applying a repair', async () => {
    const { directory, instance } = manager();
    fs.writeFileSync(instance.file, '{invalid');
    const retry = new ProductivityManager({ directory, importState: async () => { throw new Error('interrupted'); } }).init();
    await expect(retry.backupImport(retry.backupExport(), true)).rejects.toThrow('interrupted');
    expect(fs.existsSync(retry.importTransaction.file)).toBe(false);
    expect(fs.readFileSync(path.join(directory, retry.stateFile.warning.backup), 'utf8')).toBe('{invalid');
    expect(JSON.parse(fs.readFileSync(instance.file, 'utf8')).importResults[0].status).toBe('failed');
  });
  it('persists successful import receipts and makes an operation ID idempotent', async () => {
    const onImport = vi.fn(), importState = vi.fn(async () => {}), { instance, directory } = manager({ onImport, importState });
    const request = { operation: 'backupImport', apply: true, backup: instance.backupExport(), operationId: 'import-one' };
    await instance.request(request); await instance.request(request);
    expect(importState).toHaveBeenCalledOnce(); expect(onImport).toHaveBeenCalledOnce();
    const restored = new ProductivityManager({ directory }).init();
    expect(await restored.request({ operation: 'backupResults' })).toEqual([expect.objectContaining({ operationId: 'import-one', status: 'committed', applied: true })]);
  });
  it('retains a failed import result without publishing a success', async () => {
    const onImport = vi.fn(), { instance } = manager({ onImport, importState: async () => { throw new Error('test failure'); } });
    await expect(instance.request({ operation: 'backupImport', apply: true, backup: instance.backupExport(), operationId: 'import-bad' })).rejects.toThrow('test failure');
    expect(onImport).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
    expect(await instance.request({ operation: 'backupResults' })).toEqual([expect.objectContaining({ status: 'failed', error: 'test failure' })]);
  });
  it('retries a failed operation with a single final result and never replays an acknowledged commit', async () => {
    const importState = vi.fn().mockRejectedValueOnce(new Error('retry')).mockResolvedValue(undefined);
    const { instance } = manager({ importState });
    const payload = { operation: 'backupImport', operationId: 'retry', apply: true, backup: instance.backupExport() };
    await expect(instance.request(payload)).rejects.toThrow('retry');
    const result = await instance.request(payload);
    expect(result.status).toBe('committed');
    expect(await instance.request({ ...payload, backup: null })).toEqual(result);
    expect(importState).toHaveBeenCalledTimes(2);
    expect(await instance.request({ operation: 'backupResults' })).toEqual([result]);
  });
  it('omits credentials and redacts command assignments', () => {
    const { instance } = manager({ exportState: () => ({ templates: [{ id: 't1', command: 'TOKEN=abc python run.py', apiKey: 'abcd' }], password: 'secret', preferences: { layout: 'columns' } }) });
    const backup = instance.backupExport(), serialized = JSON.stringify(backup);
    expect(backup.servers[0].keyPath).toBe('C:/keys/id_key');
    expect(serialized).not.toMatch(/private-pass|PRIVATE KEY CONTENT|"apiKey"|TOKEN=abc/);
    expect(backup.state.templates[0].command).toContain('[REDACTED]');
  });
  it('previews imports and disables imported schedules/rules before explicit apply', async () => {
    const importState = vi.fn(async () => {}), { instance, directory } = manager({ importState });
    const backup = instance.backupExport(); backup.state = { rules: [{ id: 'r1', metric: 'temperature', threshold: 85, recovery: 80, enabled: true, schedule: { enabled: true } }] };
    expect(await instance.backupImport(backup)).toMatchObject({ applied: false, servers: 1 });
    expect(importState).not.toHaveBeenCalled();
    expect(await instance.backupImport(backup, true)).toMatchObject({ applied: true, recoveryAvailable: true });
    expect(importState.mock.calls[0][0].rules[0]).toMatchObject({ enabled: false });
    expect(importState.mock.calls[0][0].rules[0].schedule).toBeUndefined();
    expect(fs.existsSync(path.join(directory, 'configuration-before-import.json'))).toBe(true);
  });
  it('rejects unsafe hosts before calling the import hook', async () => {
    const importState = vi.fn(), { instance } = manager({ importState }), backup = instance.backupExport();
    backup.servers[0].host = '-o ProxyCommand=evil';
    await expect(instance.backupImport(backup, true)).rejects.toThrow(/host/);
    expect(importState).not.toHaveBeenCalled();
  });
  it('rejects conflicting server metadata, malformed reminders and invalid rules already in preview', async () => {
    const importState = vi.fn(), { instance, servers } = manager({ importState });
    servers[0].proxyJump = 'lab-gateway';
    servers[0].compress = true;
    const backup = instance.backupExport();
    expect(backup.servers[0]).toMatchObject({ proxyJump: 'lab-gateway', compress: true });
    const altered = (change) => ({ servers: [{ ...backup.servers[0], ...change }] });
    for (const invalid of [altered({ group: {} }), altered({ host: 'elsewhere' }), altered({ proxyJump: 'elsewhere' }),
      { state: { watches: [{ id: 'w', minFreeGiB: 40, durationSeconds: 2 }] } },
      { state: { rules: [{ id: 'r', metric: 'gpuUtil', name: {}, threshold: 30, recovery: 20 }] } },
      { state: { rules: [{ id: 'r', metric: 'gpuUtil', threshold: 30, recovery: 40 }] } },
      { state: { templates: [{ id: 't', command: 'x'.repeat(65537) }] } },
      { state: { templates: [{ id: 't', name: {}, command: 'echo hello' }] } }]) {
      await expect(instance.backupImport({ ...backup, ...invalid })).rejects.toThrow();
      await expect(instance.backupImport({ ...backup, ...invalid }, true)).rejects.toThrow();
    }
    expect(importState).not.toHaveBeenCalled();
  });
  it('retains independently named workspaces on merge', async () => {
    const { instance } = manager(); instance.workspaceSave({ id: 'a', serverId: 's1', name: 'A', cwd: '/a' });
    const backup = instance.backupExport(); backup.workspaces = [{ id: 'b', serverId: 's1', name: 'B', cwd: '/b' }];
    await instance.backupImport(backup, true);
    expect(instance.data.workspaces.map((item) => item.id)).toEqual(['a', 'b']);
  });
  it('strips nested secret fields and private key payloads', () => {
    expect(redact({ nested: { authorization: 'Bearer hi', api_key: 'secret', safe: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----' } })).toEqual({ nested: { safe: '[REDACTED]' } });
  });
});

describe('explicit optional webhook notifications', () => {
  it('keeps the previous encrypted hook when secure storage locks during an unrelated edit', () => {
    const { instance, directory, servers } = manager();
    const credentials = createRequire(path.resolve('electron/productivity.cjs'))('./store.cjs');
    const safeStorage = {
      isEncryptionAvailable: () => true, encryptString: () => Buffer.from('opaque'),
      decryptString: () => 'https://notify.example/private',
    };
    credentials.init({ dataDir: directory, safeStorage });
    try {
      instance.notificationSave({ url: 'https://notify.example/private', enabled: true });
      const loaded = new ProductivityManager({ directory, getServers: () => servers }).init();
      expect(loaded.notificationGet()).toMatchObject({ enabled: true, sessionOnly: false });
      safeStorage.isEncryptionAvailable = () => false;
      loaded.workspaceSave({ serverId: 's1', cwd: '/data', name: 'Run' });
      expect(() => loaded.notificationSave({ url: 'https://new.example/private' })).toThrow(/Unlock/);
      expect(JSON.parse(fs.readFileSync(loaded.file, 'utf8')).notification.url).toBe('enc:' + Buffer.from('opaque').toString('base64'));
      safeStorage.decryptString = () => 'malformed secret';
      const locked = new ProductivityManager({ directory }).init();
      expect(locked.notificationGet()).toMatchObject({ enabled: false, locked: true, endpoint: '' });
      locked.notificationSave({ clear: true });
      expect(JSON.parse(fs.readFileSync(locked.file, 'utf8')).notification.url).toBe('');
    } finally { credentials.init({ dataDir: directory }); }
  });
  it('disables invalid legacy destinations and survives an unwritable migration', () => {
    const { directory, instance } = manager();
    fs.writeFileSync(instance.file, JSON.stringify({ notification: { enabled: true, url: 'invalid endpoint' } }));
    const invalid = new ProductivityManager({ directory }).init();
    expect(invalid.notificationGet()).toMatchObject({ enabled: false, endpoint: '' });
    expect(fs.readFileSync(instance.file, 'utf8')).not.toContain('invalid endpoint');
    fs.writeFileSync(instance.file, JSON.stringify({ notification: { enabled: true, url: 'https://notify.example/private' } }));
    fs.mkdirSync(instance.file + '.tmp');
    const readonly = new ProductivityManager({ directory }).init();
    expect(readonly.stateFile.warning).toMatchObject({ locked: true });
    expect(() => readonly.notificationSave({ clear: true })).toThrow(/read-only/);
  });
  it('makes no requests until enabled, bounds rate, and hides the secret URL', async () => {
    let now = 100000; const deliver = vi.fn(async () => ({ delivered: true }));
    const { instance } = manager({ deliver, now: () => now });
    const event = { serverId: 's1', type: 'rule-triggered', title: 'Hot', body: 'token=secret' };
    expect(await instance.dispatchEvent(event)).toMatchObject({ delivered: false }); expect(deliver).not.toHaveBeenCalled();
    instance.notificationSave({ enabled: true, url: 'https://notify.example/hook?token=private', cooldownMs: 10000 });
    expect(JSON.stringify(instance.notificationGet())).not.toContain('private');
    expect(await instance.dispatchEvent(event)).toEqual({ delivered: true });
    expect(deliver.mock.calls[0][1].event.body).toBe('token=[REDACTED]');
    expect(await instance.dispatchEvent(event)).toMatchObject({ reason: 'cooldown' });
    now += 10001; await instance.dispatchEvent(event); expect(deliver).toHaveBeenCalledTimes(2);
  });
  it('rejects insecure or credential-bearing webhook URLs', () => {
    const { instance } = manager();
    expect(() => instance.notificationSave({ enabled: true, url: 'http://localhost/hook' })).toThrow(/HTTPS/);
    expect(() => instance.notificationSave({ enabled: true, url: 'https://user:pass@example.org/hook' })).toThrow(/credentials/);
  });
});

describe('configuration persistence transactions', () => {
  it('does not mutate saved workspace memory when save or delete persistence fails', async () => {
    const {instance,directory} = manager();instance.workspaceSave({id:'a',serverId:'s1',name:'A',cwd:'/a'});
    const before=JSON.stringify(instance.data), disk=fs.readFileSync(instance.file,'utf8');fs.mkdirSync(path.join(directory,'productivity.json.tmp'));
    expect(()=>instance.workspaceSave({id:'a',serverId:'s1',name:'Changed',cwd:'/changed'})).toThrow();
    await expect(instance.request({operation:'workspaceDelete',id:'a'})).rejects.toThrow();
    expect(JSON.stringify(instance.data)).toBe(before);expect(fs.readFileSync(instance.file,'utf8')).toBe(disk);
  });
  it('does not enable a webhook or change its URL when persistence fails', async () => {
    const deliver=vi.fn(async()=>({delivered:true}));const {instance,directory}=manager({deliver});
    fs.mkdirSync(path.join(directory,'productivity.json.tmp'));
    expect(()=>instance.notificationSave({enabled:true,url:'https://notify.example/private'})).toThrow();
    expect(instance.notificationGet()).toMatchObject({enabled:false,configured:false});
    expect(await instance.dispatchEvent({type:'rule-triggered'})).toMatchObject({reason:'disabled'});expect(deliver).not.toHaveBeenCalled();
  });
  it('rolls external import state back automatically if productivity commit fails', async () => {
    let external='original';const rollback=vi.fn(async()=>{external='original';});
    const {instance,directory}=manager({importState:async()=>{external='imported';return rollback;}});
    instance.workspaceSave({id:'a',serverId:'s1',name:'A',cwd:'/a'});const before=JSON.stringify(instance.data),backup=instance.backupExport();
    backup.workspaces=[{id:'b',serverId:'s1',name:'B',cwd:'/b'}];fs.mkdirSync(path.join(directory,'productivity.json.tmp'));
    await expect(instance.backupImport(backup,true)).rejects.toThrow();
    expect(external).toBe('original');expect(rollback).toHaveBeenCalledOnce();expect(JSON.stringify(instance.data)).toBe(before);expect(instance.importing).toBe(false);
  });
  it('blocks concurrent writes while import state is pending', async () => {
    let release;const pending=new Promise((resolve)=>{release=resolve;});const {instance}=manager({importState:async()=>{await pending;return()=>{};}});
    const applied=instance.backupImport(instance.backupExport(),true);
    expect(()=>instance.notificationSave({enabled:false})).toThrow(/in progress/);release();await applied;
  });
});

describe('Public diagnostics and notification recovery', () => {
  it('redacts quoted arguments, prefixed secrets, URLs and JSON fields idempotently', () => {
    const sample = "python trainer.py --token example1 --api-key 'example2 is private' --epochs 12 HF_TOKEN=example3 "
      + '{"secret":"example4","auth_token":"example5"} https://name:example6@example.com?token=example7&flag=1';
    const safe = redact(sample);
    expect(safe).not.toMatch(/example\d|is private/); expect(safe).toContain('--epochs 12');
    expect(redact(safe)).toBe(safe);
    expect(redact({ token: 's', someToken: 's', clientSecret: 's', tokens_per_second: 47 })).toEqual({ tokens_per_second: 47 });
  });
  it('only enters cooldown after confirmed delivery, and resets when the target changes', async () => {
    const deliver = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ delivered: false }).mockResolvedValue({ delivered: true });
    const { instance } = manager({ deliver });
    instance.notificationSave({ enabled: true, url: 'https://notify.example/one' });
    const fire = () => instance.dispatchEvent({ type: 'task-finished', title: 'done', serverId: 'a' });
    await expect(fire()).rejects.toThrow('timeout');
    expect((await fire()).delivered).toBe(false); expect((await fire()).delivered).toBe(true);
    expect((await fire()).reason).toBe('cooldown');
    instance.notificationSave({ enabled: true, url: 'https://notify.example/two' });
    expect((await fire()).delivered).toBe(true); expect(deliver).toHaveBeenCalledTimes(4);
  });
});
