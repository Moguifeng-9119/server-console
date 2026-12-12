const fs = require('node:fs');
const path = require('node:path');

// In a fresh Windows profile Electron 44 can encrypt before Chromium has
// committed its wrapped key. An abrupt exit during that window makes any
// saved ciphertext unreadable. Never write or log Chromium's own state.
function profileKey(directory, { windows = process.platform === 'win32', timeoutMs = 15000, pollMs = 100 } = {}) {
  const file = path.join(directory, 'Local State');
  let available = !windows, pending;
  const ready = () => {
    if (available) return true;
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'))?.os_crypt?.encrypted_key;
      available = typeof value === 'string' && value.length > 0;
    } catch { /* Missing or being replaced during the first commit. */ }
    return available;
  };
  const wait = async () => {
    if (ready()) return;
    if (!pending) {
      pending = (async () => {
        const until = performance.now() + timeoutMs;
        do {
          await new Promise((resolve) => setTimeout(resolve, pollMs));
          if (ready()) return;
        } while (performance.now() < until);
        throw new Error('The system encryption key has not been saved. Check storage and retry.');
      })().finally(() => { pending = undefined; });
    }
    await pending;
  };
  // Only legacy plaintext records are encrypted automatically during startup.
  const needsMigration = () => {
    if (ready()) return false;
    const legacy = (s) => typeof s === 'string' && s.length && !s.startsWith('enc:');
    for (const name of ['servers.json', 'webhook.json', 'productivity.json']) {
      try {
        const source = path.join(directory, name);
        if (!fs.lstatSync(source).isFile()) continue;
        const data = JSON.parse(fs.readFileSync(source, 'utf8'));
        if (name === 'servers.json' && Array.isArray(data.servers) && data.servers.some((s) => legacy(s?.password) || legacy(s?.passphrase))) return true;
        if (name === 'webhook.json' && legacy(data.url) || name === 'productivity.json' && legacy(data.notification?.url)) return true;
      } catch { /* Each service handles unreadable input and recovery separately. */ }
    }
    return false;
  };
  return { ready, wait, needsMigration };
}

module.exports = { profileKey };
