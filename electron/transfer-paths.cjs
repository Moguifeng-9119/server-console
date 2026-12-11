function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') || value.startsWith('/') || value.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid relative sync path');
  return value;
}
function windowsName(relative) {
  if (relative.split('/').some((name) => /[<>:"|?*]/.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 32) || /[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) throw new Error('Remote filename cannot be represented safely on Windows: ' + relative);
}

function transferEntries(entries, { local = false, recursive = false, platform = process.platform } = {}) {
  const names = new Set();
  for (const entry of entries) {
    const name = safeRelative(entry.name);
    if (name.includes('/')) throw new Error('Expected one file name per directory entry');
    if (recursive && (!['file', 'dir'].includes(entry.type) || entry.linkToDir)) {
      throw new Error('Unsupported file or symbolic link: ' + name);
    }
    if (local && platform === 'win32') windowsName(name);
    const key = local && ['win32', 'darwin'].includes(platform) ? name.normalize('NFC').toLowerCase() : name;
    if (names.has(key)) throw new Error('Destination filename collision: ' + name);
    names.add(key);
  }
  return entries;
}

module.exports = { safeRelative, windowsName, transferEntries };
