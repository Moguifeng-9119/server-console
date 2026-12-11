import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Connection } from '../electron/ssh.cjs';
import { pollSystem } from '../electron/monitoring/system-collector.cjs';
import { pollProcesses } from '../electron/monitoring/process-collector.cjs';
import { TieredScheduler } from '../electron/monitoring/scheduler.cjs';

describe('connection and sampler lifetime', () => {
  it('retries synchronous authentication setup errors', async () => {
    const connection = new Connection({});
    connection.authConfig = vi.fn(() => { throw new Error('auth not ready'); });
    for (let i = 0; i < 2; i++) await expect(connection.connect()).rejects.toThrow('auth not ready');
    expect(connection.authConfig).toHaveBeenCalledTimes(2);
  });

  it('disposes a pending SFTP request, including a late opening channel', async () => {
    let resolveOld;
    const connection = new Connection({});
    connection.connect = async () => {};
    connection.client = { sftp: (callback) => { resolveOld = callback; } };
    const first = connection.sftp();
    await Promise.resolve();
    connection.close();
    await expect(first).rejects.toMatchObject({ staleConnection: true });
    const next = new EventEmitter(), stale = { end: vi.fn() };
    connection.client = { sftp: (callback) => callback(null, next) };
    await expect(connection.sftp()).resolves.toBe(next);
    resolveOld(null, stale);
    expect(stale.end).toHaveBeenCalledOnce();
    await expect(connection.sftp()).resolves.toBe(next);
  });

  it.each(['exec', 'execStream'])('covers channel-open timeout, UTF-8 boundaries and SSH exit on %s', async (method) => {
    const connection = new Connection({});
    connection.connect = async () => {};
    connection.client = { exec: () => {} };
    const run = () => connection[method]('read', method === 'exec' ? 10 : { timeout: 10 });
    await expect(run()).rejects.toThrow();
    const stream = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
    connection.client.exec = (_cmd, callback) => {
      callback(null, stream);
      for (const byte of Buffer.from('测试')) {
        stream.emit('data', Buffer.from([byte]));
        stream.stderr.emit('data', Buffer.from([byte]));
      }
      stream.emit('exit', 9); stream.emit('close');
    };
    await expect(run()).resolves.toMatchObject({ code: 9, stdout: '测试', stderr: '测试' });
  });

  it('only accepts mkdir failures if an existing directory is confirmed', async () => {
    const connection = new Connection({});
    connection.sftp = async () => ({
      mkdir: (_, cb) => cb(new Error('permission denied')),
      stat: (dir, cb) => cb(null, { mode: dir === '/root' ? 0o040700 : 0o100700 }),
    });
    await expect(connection.mkdirpRemote('/root')).resolves.toBe('/root');
    await expect(connection.mkdirpRemote('/root/data')).rejects.toThrow('permission denied');
    connection.exec = async () => ({ code: 1, stderr: 'failed' });
    await expect(connection.collect()).rejects.toThrow('failed');
  });

  it('preserves process rows with delimiter text and rejects a missing memory sample', async () => {
    const stdout = 'GPU-1, 3, 800\n__GPU_QUERY_OK__\n__PS__\n2 aa 0 1 10 R 00:00 sh -c echo __PS__\n3 bb 0 1 10 R 00:00 python';
    const result = await pollProcesses({ exec: async () => ({ stdout }) });
    expect(result.gpuProcs.get('GPU-1')[0].user).toBe('bb');
    await expect(pollSystem({ exec: async () => ({ stdout: '0 0 0\n4\n__CPU__\ncpu 1 2 3 4' }) })).rejects.toThrow();
  });

  it('limits metadata failures and drops stale samples after reconnect and configuration replacement', async () => {
    let now = 100000, cfg = { id: 'a' };
    const conn = { generation: 1, status: 'online', exec: vi.fn(async () => { throw new Error('busy'); }) };
    const scheduler = new TieredScheduler({ configs: () => [cfg], getConnection: () => conn, now: () => now, onSnapshot() {}, interval: () => 200 });
    const state = scheduler.getState(cfg.id, conn);
    const stop = vi.fn();
    Object.assign(state, { caps: { hasNvidiaSmi: true }, stream: { stop, active: true, intervalMs: 200 }, streamChangedAt: now, gpuProcessesAvailable: true, processes: [{ pid: 42 }] });
    scheduler.lastRun.set('a:system', now); scheduler.lastRun.set('a:processes', now);
    for (let i = 0; i < 10; i++) { scheduler.tick(); now += 50; await Promise.resolve(); await Promise.resolve(); }
    expect(conn.exec).toHaveBeenCalledOnce();
    conn.generation++;
    scheduler.tick();
    expect(stop).toHaveBeenCalledOnce();
    const next = scheduler.getState(cfg.id, conn);
    expect(next).toMatchObject({ gpuProcessesAvailable: false, processes: [], previousCpu: null });
    cfg = { ...cfg };
    scheduler.tick();
    expect(scheduler.getState(cfg.id, conn)).not.toBe(next);
    scheduler.stop();
  });
});
