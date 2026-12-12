const crypto = require('node:crypto');
const { extname } = require('node:path');
const MAX_TEXT = 512 * 1024;
const MAX_PREVIEW = 2 * 1024 * 1024;
const images = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const lang = require('./lang.cjs');
const CHUNK = 256 * 1024;
const PROBE = 2048;
const OVERLAP = 512; // literal search is limited to 512 UTF-8 bytes
const changed = () => Object.assign(new Error('Remote file changed. Reload the view.'), { code: 'TEXT_CHANGED' });

function range(sftp, path, start, length, timeout = 20000) {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_PREVIEW ||
      !Number.isSafeInteger(start + length)) throw new Error('Invalid read range');
  if (!length) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    let size = 0, done = false;
    const chunks = [];
    const stream = sftp.createReadStream(path, { start, end: start + length - 1 });
    const finish = (error = null) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (!error && size !== length) error = changed();
      if (error) { reject(error); stream.destroy(); }
      else resolve(Buffer.concat(chunks, size));
    };
    const timer = setTimeout(() => finish(new Error('Remote read timed out')), timeout);
    stream.on('data', (bytes) => {
      if (done) return;
      size += bytes.length;
      if (size > length) finish(changed());
      else chunks.push(bytes);
    });
    stream.on('end', () => finish());
    stream.on('error', finish);
    stream.on('close', () => { if (!done) finish(new Error('Remote read interrupted')); });
  });
}
function checkPath(id, file) {
  if (typeof id !== 'string' || !id || typeof file !== 'string' || !file || file.includes('\0') || file.length > 4096) {
    throw new Error('Invalid remote file');
  }
}
function checkStat(stat) {
  if (!Number.isSafeInteger(stat.size) || stat.size < 0 || (stat.mode & 0o170000) !== 0o100000) {
    throw new Error('Only ordinary files can be opened');
  }
}
function utf8(raw, partial = false) {
  if (raw.includes(0)) throw new Error(lang.t('binary'));
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw, { stream: partial }); }
  catch { throw Object.assign(new Error(lang.t('binary')), { code: 'TEXT_ENCODING' }); }
}
class TextReader {
  constructor({ getConnection }) { this.getConnection = getConnection; this.pending = 0; }
  async binary({ id, path }) {
    checkPath(id, path);
    const conn = await this.getConnection(id);
    const stat = await conn.statRemote(path);
    checkStat(stat);
    const length = Math.min(MAX_PREVIEW, stat.size);
    const data = await range(await conn.sftp(), path, 0, length);
    return { data: data.toString('base64'), mime: images[extname(path).toLowerCase()] || 'application/octet-stream',
      truncated: stat.size > length, size: stat.size };
  }
  async read({ id, path, tail = false }) {
    checkPath(id, path);
    const conn = await this.getConnection(id);
    const stat = await conn.statRemote(path);
    checkStat(stat);
    const length = Math.min(MAX_TEXT, stat.size), start = tail ? stat.size - length : 0;
    let raw = await range(await conn.sftp(), path, start, length);
    if (tail && start) {
      let skip = 0;
      while (skip < 3 && (raw[skip] & 0xc0) === 0x80) skip++;
      raw = raw.subarray(skip);
    }
    const truncated = !!tail || length < stat.size;
    let text = utf8(raw, !tail && truncated);
    if (tail) {
      const lines = text.split('\n');
      text = lines.slice(text.endsWith('\n') ? -501 : -500).join('\n');
    }
    return { text, contentHash: truncated ? undefined : digest(raw), truncated, size: stat.size, mode: tail ? 'tail' : 'head' };
  }
  async chunk({ id, path, offset = 0, snapshot }) {
    checkPath(id, path);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % CHUNK !== 0) throw new Error('Invalid log offset');
    if (snapshot != null && (!Number.isSafeInteger(snapshot.size) || snapshot.size < 0 ||
        !/^[0-9a-f]{64}$/.test(snapshot.prefix))) throw new Error('Invalid log snapshot');
    if (this.pending >= 8) throw new Error('Too many concurrent log reads');
    this.pending++;
    try {
      const conn = await this.getConnection(id), stat = await conn.statRemote(path);
      checkStat(stat);
      // Pin the upper bound for the search. Appends are safe. Reject truncation,
      // rotation with a different prefix, or same-size rewrites with a new mtime.
      const size = snapshot?.size ?? stat.size;
      if (size > stat.size || (snapshot && stat.size === size && snapshot.mtime !== stat.mtime)) throw changed();
      if (offset && offset >= size) throw changed();
      const end = Math.min(size, offset + CHUNK);
      const start = Math.max(0, offset - 4);
      const sftp = await conn.sftp(), prefixLength = Math.min(size, PROBE);
      const [raw, head] = await Promise.all([
        range(sftp, path, start, Math.min(size, end + OVERLAP) - start),
        start ? range(sftp, path, 0, prefixLength) : null,
      ]);
      const prefix = digest(head || raw.subarray(0, prefixLength));
      if (snapshot && prefix !== snapshot.prefix) throw changed();
      if (raw.includes(0)) throw new Error(lang.t('binary'));
      return { raw: new Uint8Array(raw), start, offset, end, snapshot: { size, prefix, mtime: snapshot?.mtime ?? stat.mtime }, currentSize: stat.size };
    } finally { this.pending--; }
  }
}
module.exports = { TextReader, CHUNK, range, utf8, digest, MAX_TEXT };
