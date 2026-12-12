const crypto = require('node:crypto');
const { commitUpload } = require('./safe-files.cjs');
const { digest, MAX_TEXT, range } = require('./text-reader.cjs');
const call = (target, method, ...args) => new Promise((resolve, reject) => target[method](...args, (error, result) => error ? reject(error) : resolve(result)));
const changed = (during) => Object.assign(new Error(during
  ? 'Remote file changed during save. Original destination was preserved.'
  : 'Remote file changed. Reload and review your changes before saving.'), { code: 'TEXT_CHANGED' });

async function validate(sftp, file, hash, previous = null) {
  const stat = await call(sftp, 'lstat', file);
  if ((stat.mode & 0o170000) !== 0o100000 || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_TEXT) {
    if (previous) throw changed(true);
    throw new Error('Only complete ordinary text files can be edited');
  }
  if (previous && (stat.mode !== previous.mode || stat.uid !== previous.uid || stat.gid !== previous.gid)) throw changed(true);
  const raw = await range(sftp, file, 0, stat.size);
  if (digest(raw) !== hash) throw changed(!!previous);
  return stat;
}
class TextEditor {
  constructor({ getConnection, getStaging = () => null }) {
    this.getConnection = getConnection; this.getStaging = getStaging; this.writes = new Map();
  }
  hasLive(id) { return [...this.writes.values()].includes(id); }
  async write({ id, path: file, text, expectedHash }) {
    if (typeof id !== 'string' || !id || typeof file !== 'string' || !file.startsWith('/') || file.length > 4096 || file.includes('\0') || typeof text !== 'string' || text.includes('\0')) throw new Error('Invalid text edit');
    if (text.length > MAX_TEXT || Buffer.byteLength(text) > MAX_TEXT) throw new Error('File exceeds the editing limit');
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.toString('utf8') !== text) throw new Error('Invalid Unicode text');
    if (!/^[a-f0-9]{64}$/.test(expectedHash || '')) throw new Error('Reload the file before saving; a content fingerprint is required');
    const key = JSON.stringify([id, file]); if (this.writes.has(key)) throw new Error('Another save is in progress'); this.writes.set(key, id);
    let sftp, temporary, stage, owned = false;
    try {
      const conn = await this.getConnection(id); sftp = await conn.sftp();
      const stat = await validate(sftp, file, expectedHash);
      const taskId = 'edit-' + crypto.randomUUID();
      temporary = file + '.sc-' + taskId;
      const handle = await call(sftp, 'open', temporary, 'wx', 0o600);
      owned = true;
      try {
        stage = await this.getStaging()?.beginEdit(id, conn, file, temporary, taskId);
        if (bytes.length) await call(sftp, 'write', handle, bytes, 0, bytes.length, 0);
      } finally { await call(sftp, 'close', handle); }
      const staged = await call(sftp, 'lstat', temporary);
      if ((staged.mode & 0o170000) !== 0o100000 || staged.size !== bytes.length) throw new Error('Incomplete temporary file');
      if (staged.uid !== stat.uid || staged.gid !== stat.gid || (stat.mode & 0o7000)) {
        throw new Error('Saving would change file ownership or special permissions');
      }
      const contentHash = digest(bytes);
      if (digest(await range(sftp, temporary, 0, staged.size)) !== contentHash) throw new Error('Remote write verification failed');
      await call(sftp, 'chmod', temporary, stat.mode & 0o777);
      await validate(sftp, file, expectedHash, stat);
      stage?.check();
      await commitUpload(sftp, temporary, file); owned = false;
      return { saved: true, contentHash };
    } finally {
      try {
        if (owned) { await call(sftp, 'unlink', temporary); owned = false; }
      } finally {
        this.writes.delete(key);
        await stage?.finish(!owned);
      }
    }
  }
}
module.exports = { TextEditor, digest, MAX_TEXT };
