// Secure OS storage when available; otherwise credentials stay in memory only.
// 通过 init({ dataDir, safeStorage }) 注入，避免测试环境依赖 electron。
const fs = require('node:fs');
const path = require('node:path');

let file = null;
let dataDir = '';
let enc = null; // electron safeStorage 适配器
let sessionSecrets = new Map();
let migrationError = '';
let keychainLocked = false;
let protectedRecords = false;
let profile;

function readRecords() {
  const target = storeFile();
  let entries;
  try {
    if (!fs.lstatSync(target).isFile()) throw new Error();
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(target)));
    if (raw?.version != null && raw.version !== 1) throw new Error();
    entries = raw?.servers;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    // Parser diagnostics and OS exceptions can contain parts of the input.
    throw new Error('Invalid or unavailable server store');
  }
  if (!Array.isArray(entries)) throw new Error('Invalid server store format');
  const seen = new Set();
  for (const server of entries) {
    if (!server || typeof server !== 'object' || typeof server.id !== 'string' || !server.id || seen.has(server.id) ||
        ['password', 'passphrase', 'name', 'host', 'username', 'group', 'keyPath', 'agentPath', 'proxyJump'].some(
          (key) => server[key] != null && typeof server[key] !== 'string')) {
      throw new Error('Invalid server credential record');
    }
    seen.add(server.id);
  }
  return entries;
}

function lockCredentials() {
  keychainLocked = true;
  migrationError = 'Stored credentials unavailable. Unlock the system key store and restart ServerConsole.';
}

function readSecret(text) {
  if (!text) return '';
  const secret = decrypt(text);
  if (!secret && text.startsWith('enc:')) lockCredentials();
  else if (!secret && text !== 'plain:') migrationError = 'Credential migration failed: Invalid server credential record';
  return secret;
}

function init(opts = {}) {
  dataDir = opts.dataDir || '';
  enc = opts.safeStorage || null;
  profile = opts.profile;
  file = null;
  sessionSecrets = new Map();
  migrationError = '';
  keychainLocked = false;
  protectedRecords = false;
  // Upgrade old base64/basic_text records before exposing the server list.
  let servers;
  try { servers = readRecords(); }
  catch (error) { migrationError = 'Credential migration failed: ' + error.message; return; }
  const { backend } = info();
  const weak = (value) => !!value && (!value.startsWith('enc:') || backend === 'basic_text');
  protectedRecords = backend !== 'basic_text' && servers.some((s) => s.password?.startsWith('enc:') || s.passphrase?.startsWith('enc:'));
  if (servers.some((s) => weak(s.password) || weak(s.passphrase))) {
    const next = servers.map((s) => ({ ...s, password: readSecret(s.password), passphrase: readSecret(s.passphrase) }));
    if (migrationError) return;
    try { save(next); }
    catch { if (!keychainLocked) migrationError = 'Credential migration failed. Check local storage and restart ServerConsole.'; }
  }
}

function info() {
  let backend = 'unavailable';
  try {
    backend = enc?.getSelectedStorageBackend ? enc.getSelectedStorageBackend() : 'os';
    const encryptionAvailable = !!(enc && enc.isEncryptionAvailable() && backend !== 'basic_text');
    return { encryptionAvailable, backend, mode: encryptionAvailable ? 'encrypted' : 'session', migrationError, keychainLocked };
  } catch { return { encryptionAvailable: false, backend, mode: 'session', migrationError, keychainLocked }; }
}

function storeFile() {
  if (!file) file = path.join(dataDir || require('electron').app.getPath('userData'), 'servers.json');
  return file;
}

function encrypt(v) {
  if (!v) return '';
  if (info().encryptionAvailable) {
    if (profile && !profile.ready()) throw new Error('The system encryption key has not been saved. Check storage and retry.');
    return `enc:${enc.encryptString(v).toString('base64')}`;
  }
  return '';
}

function decrypt(v) {
  if (!v || typeof v !== 'string') return '';
  if (!v.startsWith('enc:') && !v.startsWith('plain:')) return v;
  try {
    const encrypted = v.startsWith('enc:');
    const raw = v.slice(encrypted ? 4 : 6);
    const bytes = Buffer.from(raw, 'base64');
    if (bytes.toString('base64') !== raw) return '';
    if (encrypted) return enc?.decryptString(bytes) || '';
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { return ''; }
}

function load() {
  try {
    const servers = readRecords();
    if (protectedRecords && !info().encryptionAvailable) lockCredentials();
    return servers.map((s) => ({
      ...s,
      password: sessionSecrets.get(s.id)?.password ?? readSecret(s.password),
      passphrase: sessionSecrets.get(s.id)?.passphrase ?? readSecret(s.passphrase),
    }));
  } catch (error) {
    migrationError = 'Credential migration failed: ' + error.message;
    return [];
  }
}

function save(servers) {
  const available = info().encryptionAvailable;
  if (protectedRecords && !available) lockCredentials();
  if (keychainLocked) throw new Error(migrationError);
  if (migrationError) throw new Error(migrationError + '; repair or restore servers.json before saving');
  const nextSecrets = new Map();
  const payload = {
    servers: servers.map(({ password, passphrase, ...rest }) => {
      nextSecrets.set(rest.id, { password: password || '', passphrase: passphrase || '' });
      const record = { ...rest, password: encrypt(password), passphrase: encrypt(passphrase) };
      if (available && ((password && !record.password) || (passphrase && !record.passphrase))) {
        lockCredentials(); throw new Error(migrationError);
      }
      return record;
    }),
  };
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  const temp = storeFile() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(temp, storeFile());
  sessionSecrets = nextSecrets;
  protectedRecords = payload.servers.some((s) => s.password || s.passphrase);
}

// 给渲染进程的列表不含密钥
function publicView(s) {
  const { password, passphrase, ...rest } = s;
  return { ...rest, hasPassword: Boolean(password), hasPassphrase: Boolean(passphrase) };
}

module.exports = {
  init,
  load,
  save,
  publicView,
  encrypt,
  beforeEncrypt: async () => { if (profile && info().encryptionAvailable) await profile.wait(); },
  decrypt,
  encryptionAvailable: () => info().encryptionAvailable,
  info,
};
