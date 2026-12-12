import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import lang from '../electron/lang.cjs';
const directories = [];
afterEach(() => {
  lang.setLanguage('en');
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(platform = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-main-settings-')); directories.push(root);
  const handlers = new Map(), menus = [], dialogs = [], opened = [];
  let quits = 0;
  const file = path.resolve('electron/main.cjs'), realRequire = createRequire(file);
  const electron = {
    app: { getPath: () => root, getVersion: () => '0.12.1', on() {}, requestSingleInstanceLock: () => false, quit() { quits++; } },
    dialog: { showMessageBox: async (options) => { dialogs.push(options); return { response: 0 }; } },
    shell: { openPath: async (folder) => opened.push(folder) },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    Tray: class { setContextMenu(menu) { menus.push(menu); } setToolTip() {} on() {} },
    Menu: { buildFromTemplate: (menu) => menu }, nativeImage: { createEmpty: () => ({}), createFromPath: () => ({ resize: () => ({}) }) },
  };
  const context = { require: (name) => name === 'electron' ? electron : name === './ipc.cjs' ? {} : name === './lang.cjs' ? lang : name === './updates.cjs'
      ? { checkUpdate: async () => { throw new Error('HTTP 429'); } } : realRequire(name),
    __dirname: path.dirname(file), process: { platform, env: {}, on() {} },
    module: { exports: {} }, console, setTimeout, fetch: async () => ({ ok: false, status: 429 }), AbortSignal };
  vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nmodule.exports = {loadAppSettings, createTray, showStartupError};', context);
  return { root, handlers, menus, dialogs, opened, quitCount: () => quits, control: context.module.exports };
}
describe('main-process language settings', () => {
  it('offers local recovery without disclosing file contents or leaving a hidden process', async () => {
    const f = fixture(), before = f.quitCount();
    lang.setLanguage('zh-CN');
    await f.control.showStartupError({ code: 'CONFIG_RECOVERY_FAILED', message: 'private-fixture' });
    expect(f.dialogs[0]).toMatchObject({ message: lang.t('cfgBanner.startupFailed'), cancelId: 1 });
    expect(f.dialogs[0].detail).toContain('configuration-import-journal.json');
    expect(f.opened).toEqual([f.root]);
    expect(f.quitCount()).toBe(before + 1);
    expect(JSON.stringify(f.dialogs) + fs.readFileSync(path.join(f.root, 'error.log'), 'utf8')).not.toContain('private-fixture');
  });
  it('exposes manual updates for the unsigned macOS build', () => {
    const f = fixture('darwin'); f.control.loadAppSettings();
    expect(f.handlers.get('app:get-settings')().updateSupported).toBe(false);
    expect(f.handlers.get('update:auto-install')(null, true)).toBe(false);
  });
  it('does not override system language detection with an unsaved default', () => {
    const f = fixture(); f.control.loadAppSettings();
    expect(f.handlers.get('app:get-settings')().language).toBeUndefined();
  });
  it('restores language before creating the tray and preserves it when close behavior changes', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.root, 'appsettings.json'), JSON.stringify({ closeAction: 'ask', language: 'de' }));
    f.control.loadAppSettings(); f.control.createTray();
    expect(f.menus.at(-1)[0].label).toBe('Hauptfenster anzeigen');
    f.handlers.get('app:set-settings')(null, { closeAction: 'minimize' });
    expect(JSON.parse(fs.readFileSync(path.join(f.root, 'appsettings.json'), 'utf8'))).toEqual({ closeAction: 'minimize', language: 'de' });
    expect(f.handlers.get('app:get-settings')().language).toBe('de');
  });
  it('refreshes the tray on successful switch and rejects unknown language paths', () => {
    const f = fixture(); f.control.createTray();
    expect(f.handlers.get('app:set-language')(null, 'fr')).toBe(true);
    expect(f.menus.at(-1)[0].label).toBe('Afficher la fenêtre principale');
    expect(f.handlers.get('app:set-language')(null, '../../package')).toBe(false);
    expect(lang.getLanguage()).toBe('fr');
  });
  it('leaves memory and tray unchanged when language persistence fails', () => {
    const f = fixture(); f.control.createTray();
    fs.mkdirSync(path.join(f.root, 'appsettings.json.tmp'));
    expect(() => f.handlers.get('app:set-language')(null, 'de')).toThrow();
    expect(lang.getLanguage()).toBe('en');
    expect(f.menus).toHaveLength(1);
  });
  it('reports API errors as failure through the actual update IPC handler', async () => {
    const f = fixture();
    const result = await f.handlers.get('app:check-update')();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('HTTP 429');
  });
});

  it('preserves auto update and phone status credentials across language and close settings changes', () => {
    const f = fixture(); const statusPage = { enabled: true, token: 'test-token', port: 8080 };
    fs.writeFileSync(path.join(f.root, 'appsettings.json'), JSON.stringify({ closeAction: 'ask', language: 'en', updateAutoInstall: true, statusPage, futureSetting: 7 }));
    f.control.loadAppSettings(); f.handlers.get('app:set-language')(null, 'de'); f.handlers.get('app:set-settings')(null, { closeAction: 'minimize' });
    expect(JSON.parse(fs.readFileSync(path.join(f.root, 'appsettings.json'), 'utf8'))).toEqual({ closeAction: 'minimize', language: 'de', updateAutoInstall: true, statusPage, futureSetting: 7 });
  });
