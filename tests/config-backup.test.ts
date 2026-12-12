import { describe, expect, it } from 'vitest';
import { isThresholds, panelMaterial, readSessionNames } from '../src/telemetry/preferences';
import { exportPresentationBackup, importPresentationBackup, validatePresentationBackup, stagePresentationImport, settlePresentationImport, recoverPresentationImports } from '../src/telemetry/config-backup';

function storage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return { get length() { return values.size; }, key: (index: number) => [...values.keys()][index] || null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
describe('configuration presentation migration', () => {
  it('keeps the previous switch semantics and accepts explicit glass in a backup', () => {
    for (const [old, material] of [['1', 'solid'], ['0', 'system'], ['glass', 'glass']] as const) {
      const preferences = { 'sc.opaque': old };
      const copy = storage();
      importPresentationBackup(copy, exportPresentationBackup(storage(preferences)));
      expect(panelMaterial(copy.getItem('sc.opaque'))).toBe(material);
      expect(exportPresentationBackup(copy)).toEqual(preferences);
    }
    expect(panelMaterial(null)).toBe('system');
    expect(panelMaterial('invalid')).toBe('system');
    expect(() => validatePresentationBackup({ 'sc.opaque': 'invalid' })).toThrow();
  });
  it('restores the last committed material after a restart without accepting a failed import', async () => {
    const local = storage({ 'sc.opaque': '1' });
    stagePresentationImport(local, 'glass', { 'sc.opaque': 'glass' });
    stagePresentationImport(local, 'system', { 'sc.opaque': '0' });
    await recoverPresentationImports(local, async () => [
      { operationId: 'system', status: 'failed' }, { operationId: 'glass', status: 'committed' },
    ]);
    expect(exportPresentationBackup(local)).toEqual({ 'sc.opaque': 'glass' });
  });
  it('accepts the slider endpoints and rejects invalid monitoring levels and corrupt titles', () => {
    expect(isThresholds({ warn: 10, high: 75, crit: 100 })).toBe(true);
    for (const value of [null, 0, [], { warn: 1, high: 2, crit: 3 }, { warn: 50, high: 50, crit: 90 },
      { warn: 75, high: 80, crit: 101 }, { warn: 50, high: 80.5, crit: 90 }]) expect(isThresholds(value)).toBe(false);
    expect(readSessionNames('null')).toEqual({});
    expect(readSessionNames('{"t1":{"invalid":true}}')).toEqual({});
    expect(readSessionNames('{"t1":"Lab"}')).toEqual({ t1: 'Lab' });
  });
  it('round trips recognized drawer and workspace preferences without copying other stored values', () => {
    const layout = { 'sc.panel.editor.width': '922', 'sc.panel.commands.width': '540', 'sc.term.ratio.host-1.columns': '60', 'sc.term.ratio.host-1.rows': '40',
      'sc.fm.split': '25', 'sc.sidebar.w': '320', 'sc.navHidden': '0', 'sc.opaque': '1', 'sc.homeView': 'experiments',
      'sc.history.range': '604800000', 'sc.gpu.matrix': 'true', 'sc.panel.workspace.width': '420',
      'sc.thresholds': '{"warn":35,"high":60,"crit":100}', 'sc.tempAlert': '98' };
    const copy = exportPresentationBackup(storage({ ...layout, 'sc.term.output.host-1': 'no',
      'sc.panel.unknown.width': '520', 'sc.alertsEnabled': 'true', 'sc.webhook.url': 'no' }));
    expect(copy).toEqual(layout);
    const fresh = storage();
    const undo = importPresentationBackup(fresh, copy);
    expect(exportPresentationBackup(fresh)).toEqual(layout);
    undo(); expect(fresh.length).toBe(0);
    for (const item of [{ 'sc.panel.transfer.width': '380' }, { 'sc.panel.editor.width': '2000' }, { 'sc.opaque': 'true' },
      { 'sc.term.ratio.gpu.rows': '19' }, { 'sc.fm.split': '81' }, { 'sc.homeView': 'files' }, { 'sc.history.range': '2' },
      { 'sc.tempAlert': '111' }, { 'sc.thresholds': '{"warn":60,"high":50,"crit":95}' }, { 'sc.thresholds': 'null' }]) {
      expect(() => validatePresentationBackup(item)).toThrow();
    }
  });
  it('restores older pending preferences before the latest commit and skips IPC for a clean startup', async () => {
    const target = storage();
    expect(await recoverPresentationImports(target, async () => { throw new Error('unexpected call'); })).toBe(false);
    stagePresentationImport(target, 'old', { 'sc.lang': 'fr', 'sc.theme.user': 'light' });
    stagePresentationImport(target, 'rejected', { 'sc.theme.user': 'dark' });
    stagePresentationImport(target, 'new', { 'sc.lang': 'ja' });
    expect(await recoverPresentationImports(target, async () => [
      { operationId: 'new', status: 'committed' }, { operationId: 'rejected', status: 'failed' }, { operationId: 'old', status: 'committed' },
    ])).toBe(true);
    expect(exportPresentationBackup(target)).toEqual({ 'sc.lang': 'ja', 'sc.theme.user': 'light' });
    expect(target.length).toBe(2);
  });
  it('retains pending data for recovery when the backend has no committed result', async () => {
    const target = storage({ 'sc.lang': 'en' });
    stagePresentationImport(target, 'offline', { 'sc.lang': 'ko' });
    await expect(recoverPresentationImports(target, async () => [])).rejects.toThrow(/Missing/);
    expect(target.getItem('sc.pendingImport.offline')).not.toBeNull();
    expect(target.getItem('sc.lang')).toBe('en');
  });
  it('does not block startup or apply a late lookup after the startup budget', async () => {
    const target = storage({ 'sc.lang': 'en' });
    stagePresentationImport(target, 'slow', { 'sc.lang': 'fr' });
    let finish!: () => void;
    await expect(recoverPresentationImports(target, () => new Promise((resolve) => {
      finish = () => resolve([{ operationId: 'slow', status: 'committed' }]);
    }), 10)).rejects.toThrow(/timed out/);
    finish(); await Promise.resolve();
    expect(target.getItem('sc.pendingImport.slow')).not.toBeNull();
    expect(target.getItem('sc.lang')).toBe('en');
  });
  it('restores valid imports even with an unreadable staged record', async () => {
    const target = storage({ 'sc.pendingImport.bad': '{' });
    stagePresentationImport(target, 'ok', { 'sc.lang': 'fr' });
    await expect(recoverPresentationImports(target, async () => [
      { operationId: 'bad', status: 'committed' }, { operationId: 'ok', status: 'committed' },
    ])).rejects.toThrow(/invalid/);
    expect(target.getItem('sc.pendingImport.bad')).toBe('{');
    expect(target.getItem('sc.pendingImport.ok')).toBeNull();
    expect(target.getItem('sc.lang')).toBe('fr');
  });
  it('rolls back newer writes first so the old values fit a full storage quota', () => {
    const target = storage({ 'sc.lang': 'zh-CN' });
    const write = target.setItem;
    target.setItem = (key, value) => {
      const other = Object.entries(exportPresentationBackup(target)).reduce((n, [k, v]) => k === key ? n : n + v.length, 0);
      if (other + value.length > 5) throw new Error('quota');
      write(key, value);
    };
    expect(() => importPresentationBackup(target, { 'sc.lang': 'fr', 'sc.opaque': '1', 'sc.theme.user': 'dark' })).toThrow('quota');
    expect(exportPresentationBackup(target)).toEqual({ 'sc.lang': 'zh-CN' });
  });
  it('leaves live preferences unchanged until a committed import receipt is available after reload', () => {
    const target = storage({ 'sc.lang': 'en' }); stagePresentationImport(target, 'pending', { 'sc.lang': 'fr' });
    expect(target.getItem('sc.lang')).toBe('en');
    expect(settlePresentationImport(target, { operationId: 'pending', status: 'committed' })).toBe(true);
    expect(target.getItem('sc.lang')).toBe('fr'); expect(target.getItem('sc.pendingImport.pending')).toBeNull();
    expect(settlePresentationImport(target, { operationId: 'pending', status: 'committed' })).toBe(false);
  });
  it('discards staged preferences after recovery reports an interrupted import', () => {
    const target = storage({ 'sc.lang': 'en' }); stagePresentationImport(target, 'pending', { 'sc.lang': 'fr' });
    settlePresentationImport(target, { operationId: 'pending', status: 'failed' });
    expect(target.getItem('sc.lang')).toBe('en'); expect(target.getItem('sc.pendingImport.pending')).toBeNull();
  });
  it('exports layout, names and valid appearance settings while excluding secrets and session output', () => {
    expect(exportPresentationBackup(storage({ 'sc.term.layout.host-1': 'columns', 'sc.term.names.host-1': '{"term-1":"Training"}', 'sc.lang': 'zh-CN', 'ssh.password': 'secret', 'sc.term.output.host-1': 'private output' })))
      .toEqual({ 'sc.term.layout.host-1': 'columns', 'sc.term.names.host-1': '{"term-1":"Training"}', 'sc.lang': 'zh-CN' });
  });
  it('rejects injected keys, invalid layouts, oversized names and unsupported settings before applying', () => {
    for (const value of [{ 'ssh.password': 'secret' }, { 'sc.term.layout.host-1': 'script' }, { 'sc.term.names.host-1': JSON.stringify({ term: 'x'.repeat(81) }) }, { 'sc.refreshMs': '1' }]) expect(() => validatePresentationBackup(value)).toThrow();
  });
  it('preserves old settings when storage cannot complete an import', () => {
    const target = storage({ 'sc.lang': 'en' }); const write = target.setItem; let failed = false;
    target.setItem = (key, value) => { if (key === 'sc.theme.user' && !failed) { failed = true; throw new Error('quota'); } write(key, value); };
    expect(() => importPresentationBackup(target, { 'sc.lang': 'zh-CN', 'sc.theme.user': 'dark' })).toThrow('quota');
    expect(target.getItem('sc.lang')).toBe('en'); expect(target.getItem('sc.theme.user')).toBeNull();
  });
});
