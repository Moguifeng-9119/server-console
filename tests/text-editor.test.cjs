import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TransferStaging } from '../electron/transfer-staging.cjs';
import { validEntry } from '../electron/stage-journal.cjs';
import { Readable } from 'node:stream';
import { TextEditor, digest, MAX_TEXT } from '../electron/text-editor.cjs';
function fixture() {
  const files = new Map([['/work.py', Buffer.from('original')]]); const modes = [];
  const sftp = {
    lstat: (file, cb) => cb(null, { mode: 0o100640, size: files.get(file).length }),
    createReadStream: (file) => Readable.from([files.get(file)]),
    open: (file, flags, mode, cb) => { expect(flags).toBe('wx'); expect(mode).toBe(0o600); files.set(file, Buffer.alloc(0)); cb(null, file); },
    write: (file, bytes, _start, _length, _offset, cb) => { files.set(file, bytes); cb(); },
    close: (_handle, cb) => cb(),
    chmod: (file, mode, cb) => { modes.push(mode); cb(); },
    rename: (from, to, cb) => { files.set(to, files.get(from)); files.delete(from); cb(); },
    unlink: (file, cb) => { files.delete(file); cb(); },
  };
  const editor = new TextEditor({ getConnection: async () => ({ sftp: async () => sftp }) });
  return { files, sftp, editor, modes, request: { id: 'a', path: '/work.py', text: 'updated', expectedHash: digest(Buffer.from('original')) } };
}
const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function recoverable() {
  const f = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-edit-')); dirs.push(dir);
  const host = { endpoint: 'original' };
  const conn = { sftp: async () => f.sftp, endpoint: 'original' };
  const manager = { storeFile: path.join(dir, 'tasks'), tasks: new Map(), _conn: async () => conn };
  const open = () => new TransferStaging(manager, (_id, connection) => (connection || host).endpoint);
  const staging = open();
  const editor = new TextEditor({ getConnection: async () => conn, getStaging: () => staging });
  return { ...f, editor, host, staging, open };
}
describe('reviewed remote text replacement', () => {
  it('pins the stage before writing and excludes it from concurrent cleanup', async () => {
    const f = recoverable(), writing = Promise.withResolvers(), proceed = Promise.withResolvers();
    const write = f.sftp.write;
    f.sftp.write = async (...args) => { writing.resolve(); await proceed.promise; write(...args); };
    const saving = f.editor.write(f.request);
    await writing.promise;
    expect(f.editor.hasLive('a')).toBe(true);
    const [stage] = f.staging.journal.list();
    expect(stage).toMatchObject({ side: 'remote', disposition: 'cleanup', kind: 'edit' });
    expect(validEntry({ ...stage, path: '/work.py' }, stage.owner)).toBe(false);
    await f.staging.collect({ serverId: 'a' });
    expect(f.files.has(stage.path)).toBe(true);
    await expect(f.editor.write(f.request)).rejects.toThrow('in progress');
    proceed.resolve(); await saving;
    expect(f.editor.hasLive('a')).toBe(false);
    expect(f.open().journal.list()).toEqual([]);
    expect(f.files.size).toBe(1);
  });
  it('retains exact ownership after interrupted cleanup and refuses to redirect it', async () => {
    const f = recoverable(), unlink = f.sftp.unlink;
    f.sftp.write = (_a, _b, _c, _d, _e, cb) => cb(new Error('network down'));
    f.sftp.unlink = (_a, cb) => cb(new Error('offline'));
    await expect(f.editor.write(f.request)).rejects.toThrow('offline');
    const [stage] = f.open().journal.list();
    expect(f.files.has(stage.path)).toBe(true);
    f.sftp.unlink = vi.fn(unlink);
    f.host.endpoint = 'other'; await f.open().collect({ serverId: 'a' });
    expect(f.sftp.unlink).not.toHaveBeenCalled();
    f.host.endpoint = 'original'; await f.open().collect({ serverId: 'a' });
    expect(f.sftp.unlink).toHaveBeenCalledTimes(1);
    expect(f.files.size).toBe(1);
    expect(f.files.get('/work.py').toString()).toBe('original');
    expect(f.open().journal.list()).toEqual([]);
  });
  it('aborts before writing if staging metadata cannot be stored', async () => {
    const f = recoverable();
    f.staging.journal.loadError = 'Unreadable file';
    const write = vi.spyOn(f.sftp, 'write');
    await expect(f.editor.write(f.request)).rejects.toThrow('Unreadable file');
    expect(write).not.toHaveBeenCalled();
    expect(f.files.size).toBe(1);
  });
  it('preserves file mode and returns a new fingerprint', async () => {
    const f = fixture(); const result = await f.editor.write(f.request);
    expect(f.files.get('/work.py').toString()).toBe('updated'); expect(f.modes).toEqual([0o640]); expect(f.files.size).toBe(1); expect(result.contentHash).toBe(digest(Buffer.from('updated')));
  });
  it('uses POSIX rename when standard SFTP rename cannot replace an existing file', async () => {
    const f = fixture(); const rename = f.sftp.rename; f.sftp.ext_openssh_rename = rename; f.sftp.rename = (_a, _b, cb) => cb(new Error('Failure: destination exists'));
    await f.editor.write(f.request); expect(f.files.get('/work.py').toString()).toBe('updated');
  });
  it('rejects a stale editor without touching remote content', async () => {
    const f = fixture(); f.files.set('/work.py', Buffer.from('another user edit'));
    await expect(f.editor.write(f.request)).rejects.toThrow('Remote file changed'); expect(f.files.get('/work.py').toString()).toBe('another user edit'); expect(f.files.size).toBe(1);
  });
  it('removes the stage if the destination changes during upload', async () => {
    const f = fixture(); const write = f.sftp.write;
    f.sftp.write = (file, bytes, a, b, c, cb) => { write(file, bytes, a, b, c, () => { f.files.set('/work.py', Buffer.from('late edit')); cb(); }); };
    await expect(f.editor.write(f.request)).rejects.toThrow('changed during save'); expect(f.files.get('/work.py').toString()).toBe('late edit'); expect(f.files.size).toBe(1);
  });
  it('preserves the original if the staged bytes have the correct size but wrong content', async () => {
    const f = fixture();
    f.sftp.write = (file, bytes, _start, _length, _offset, cb) => { f.files.set(file, Buffer.alloc(bytes.length, 65)); cb(); };
    await expect(f.editor.write(f.request)).rejects.toThrow('verification failed');
    expect(f.files.size).toBe(1); expect(f.files.get('/work.py').toString()).toBe('original');
  });
  it('does not replace the file if the owner, group, file type or special permissions would change', async () => {
    for (const metadata of [{ uid: 1 }, { gid: 1 }, { mode: 0o120777 }, { mode: 0o104640 }]) {
      const f = fixture();
      f.sftp.lstat = (file, cb) => cb(null, { mode: 0o100640, uid: 0, gid: 0, size: f.files.get(file).length,
        ...(file === '/work.py' ? metadata : {}) });
      await expect(f.editor.write(f.request)).rejects.toThrow();
      expect(f.files.size).toBe(1); expect(f.files.get('/work.py').toString()).toBe('original');
    }
  });
  it('refuses missing fingerprints and oversized edits', async () => {
    const f = fixture(); await expect(f.editor.write({ ...f.request, expectedHash: undefined })).rejects.toThrow('fingerprint');
    await expect(f.editor.write({ ...f.request, text: 'a'.repeat(MAX_TEXT + 1) })).rejects.toThrow('limit');
  });
});
