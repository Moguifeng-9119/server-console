// A local undo journal for the three files changed by configuration import.
// The server bytes are already encrypted by store.cjs; never serialize decrypted credentials.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const names = ['servers.json', 'workbench.json', 'productivity.json'];
const checksum = (files) => createHash('sha256').update(JSON.stringify(files)).digest('hex');
function readJournal(file) {
  let journal;
  try { journal = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('Unreadable configuration import journal'); }
  if (journal?.version !== 1 || !['pending', 'committed'].includes(journal.status) || !journal.files ||
      typeof journal.operationId !== 'string' || !/^[\w-]{1,100}$/.test(journal.operationId) ||
      journal.checksum !== undefined && journal.checksum !== checksum(journal.files)) throw new Error('Invalid configuration import journal');
  // Fully check the pre-import image before replacing even the first file.
  for (const name of names) {
    const value = journal.files[name];
    if (value !== null && (typeof value !== 'string' || Buffer.from(value, 'base64').toString('base64') !== value)) {
      throw new Error('Incomplete configuration import journal');
    }
  }
  return journal;
}
function atomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.import-tmp', fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
class ConfigurationTransaction {
  constructor(directory) { this.directory = directory; this.file = path.join(directory, 'configuration-import-journal.json'); }
  begin(operationId) {
    if (fs.existsSync(this.file)) throw new Error('An earlier configuration import requires recovery');
    const files = Object.fromEntries(names.map((name) => { const file = path.join(this.directory, name); return [name, fs.existsSync(file) ? fs.readFileSync(file).toString('base64') : null]; }));
    atomic(this.file, JSON.stringify({ version: 1, operationId, status: 'pending', files, checksum: checksum(files) }));
  }
  finish() {
    const journal = readJournal(this.file);
    for (const name of names) {
      const file = path.join(this.directory, name);
      if (fs.existsSync(file)) { const fd = fs.openSync(file, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
    }
    atomic(this.file, JSON.stringify({ ...journal, status: 'committed' }));
    try { fs.unlinkSync(this.file); } catch { /* The committed marker is safe to recover. */ }
  }
  recover() {
    if (!fs.existsSync(this.file)) return null;
    const journal = readJournal(this.file);
    if (journal.status === 'pending') {
      const previous = journal.files['productivity.json'];
      let data;
      try {
        data = previous == null ? { version: 1, workspaces: [] } : JSON.parse(Buffer.from(previous, 'base64').toString('utf8'));
      } catch { throw new Error('Invalid configuration recovery image'); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.importResults != null && !Array.isArray(data.importResults)) {
        throw new Error('Invalid configuration recovery image');
      }
      const earlier = (data.importResults || []).filter((item) => item?.operationId !== journal.operationId);
      data.importResults = [{ operationId: journal.operationId, status: 'failed', applied: false, error: 'Interrupted configuration import was rolled back during recovery', at: Date.now() }, ...earlier].slice(0, 20);
      for (const name of names) {
        const value = journal.files[name], file = path.join(this.directory, name);
        if (name === 'productivity.json') atomic(file, JSON.stringify(data));
        else if (value === null) { if (fs.existsSync(file)) fs.unlinkSync(file); }
        else atomic(file, Buffer.from(value, 'base64'));
      }
    }
    fs.unlinkSync(this.file);
    return { operationId: journal.operationId, status: journal.status };
  }
}
module.exports = { ConfigurationTransaction };
