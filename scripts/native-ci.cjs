// Exercise the app built by the current runner; do not launch portable wrappers or mounted DMGs.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync, execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const candidates = process.platform === 'win32' ? ['release/win-unpacked/ServerConsole.exe']
  : process.platform === 'darwin' ? ['release/mac-universal/ServerConsole.app/Contents/MacOS/ServerConsole', 'release/mac-arm64/ServerConsole.app/Contents/MacOS/ServerConsole', 'release/mac/ServerConsole.app/Contents/MacOS/ServerConsole']
  : ['release/linux-unpacked/serverconsole', 'release/linux-unpacked/server-console'];
const executablePath = candidates.map((name) => path.join(root, name)).find((name) => fs.existsSync(name));
if (!executablePath) throw new Error('Current unpacked application missing: ' + candidates.join(', '));
if (process.platform === 'darwin' && executablePath.includes('/mac-universal/')) {
  // npm builds the optional ssh2 addon for the host Node ABI. Universal
  // packages use ssh2's built-in Node crypto path on both architectures.
  const resources = path.resolve(path.dirname(executablePath), '../Resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  if (fs.existsSync(path.join(unpacked, 'node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node'))) throw new Error('Unexpected host-specific SSH addon');
  const binaries = fs.readdirSync(unpacked, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.node'));
  for (const file of [executablePath, ...binaries.map((file) => path.join(unpacked, file))]) {
    execFileSync('/usr/bin/lipo', [file, '-verify_arch', 'arm64', 'x86_64']);
  }
  console.log('PASS universal macOS executable and native addons');
}
for (const script of [['terminal-e2e.cjs'], ['window-layout-check.cjs', '--native'], ['packaged-v18-check.cjs']]) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script[0]), ...script.slice(1)], {cwd: root, env: {...process.env, SC_ELECTRON_PATH: executablePath}, stdio: 'inherit', timeout: 180000, windowsHide: true});
  if (result.error) throw result.error;
  if (result.status !== 0) { process.exitCode = result.status ?? 1; break; }
}
