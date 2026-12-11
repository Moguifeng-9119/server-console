import { describe, expect, it, vi } from 'vitest';
import { Readable, Writable } from 'node:stream';
import { TransferManager, pump, makeGate } from '../electron/transfer.cjs';
import { transferEntries } from '../electron/transfer-paths.cjs';
import { commitIfMissing } from '../electron/safe-files.cjs';

describe('transfer completion', () => {
  it.each(['source', 'destination'])('aborts an early %s close instead of hanging or acknowledging data', async (side) => {
    const gate = makeGate();
    const source = new Readable({ read() {} });
    const destination = new Writable({ write(_bytes, _encoding, cb) { cb(); } });
    const result = pump(source, destination, () => {}, gate);
    (side === 'source' ? source : destination).destroy();
    await expect(result).rejects.toThrow('closed before');
    expect(gate._streams.size).toBe(0);
  });
  it('retains every pending sync receipt beyond the finished history cap', async () => {
    let waiting = true;
    const queue = new TransferManager({ retainGroup: () => waiting });
    for (let i = 0; i < 240; i++) queue.tasks.set(String(i), { id: String(i), kind: 'upload', groupId: 'batch', status: 'done', finishedAt: i });
    expect(queue.list()).toHaveLength(240);
    expect(await queue.remove('0')).toBe(false);
    expect(queue.getTask('0').status).toBe('done');
    waiting = false;
    expect(queue.list()).toHaveLength(200);
    expect(queue.getTask('0')).toBeUndefined();
  });
  it('does not restart the save deadline on each progress event', () => {
    vi.useFakeTimers();
    try {
      const queue = new TransferManager({});
      queue.storeFile = 'test';
      queue._persistNow = vi.fn();
      queue.saveSoon();
      for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(220); queue.saveSoon(); }
      expect(queue._persistNow).toHaveBeenCalledTimes(1);
      queue.flush();
      expect(queue._persistNow).toHaveBeenCalledTimes(2);
      expect(queue._saveTimer).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it('skips an existing file without reading the relay source, and fails on access errors', async () => {
    const queue = new TransferManager({});
    const call = (error) => queue._relayOneFile({ ignoreExisting: true }, makeGate(), {}, { lstat: (_, cb) => cb(error) }, '/in', '/out', 16);
    await expect(call(null)).resolves.toBeUndefined();
    await expect(call(new Error('denied'))).rejects.toThrow('denied');
  });
  it('preserves a concurrently created target and only erases its own stage', async () => {
    const unlink = vi.fn((_item, cb) => cb(null));
    const ext = vi.fn();
    await commitIfMissing({ lstat: (_, cb) => cb(null), rename: (_, _to, cb) => cb(new Error('exists')), unlink, ext_openssh_rename: ext }, '/owned.part', '/target');
    expect(ext).not.toHaveBeenCalled();
    expect(unlink.mock.calls.map(([file]) => file)).toEqual(['/owned.part']);
  });
  it('validates each remote directory name before joining with the target root', () => {
    const valid = (names) => transferEntries(names.map((name) => ({ name, type: 'file' })), { local: true, platform: 'win32' });
    expect(valid(['模型.bin', 'data'])).toHaveLength(2);
    for (const names of [['a', 'A'], ['CON.txt'], ['a/b'], ['..'], ['../x'], ['a\\b'], ['a:b'], ['a.']]) expect(() => valid(names)).toThrow();
    expect(() => transferEntries([{ name: 'x', type: 'link' }], { recursive: true })).toThrow(/link/);
  });
});
