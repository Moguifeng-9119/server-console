import { describe, expect, it } from 'vitest';
import { isThresholds, readSessionNames } from '../src/telemetry/preferences';
import { exportPresentationBackup, importPresentationBackup, validatePresentationBackup, stagePresentationImport, settlePresentationImport } from '../src/telemetry/config-backup';

function storage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return { get length() { return values.size; }, key: (index: number) => [...values.keys()][index] || null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
describe('configuration presentation migration', () => {
  it('accepts the slider endpoints and rejects invalid monitoring levels and corrupt titles', () => {
    expect(isThresholds({ warn: 10, high: 75, crit: 100 })).toBe(true);
    for (const value of [null, 0, [], { warn: 1, high: 2, crit: 3 }, { warn: 50, high: 50, crit: 90 },
      { warn: 75, high: 80, crit: 101 }, { warn: 50, high: 80.5, crit: 90 }]) expect(isThresholds(value)).toBe(false);
    expect(readSessionNames('null')).toEqual({});
    expect(readSessionNames('{"t1":{"invalid":true}}')).toEqual({});
    expect(readSessionNames('{"t1":"Lab"}')).toEqual({ t1: 'Lab' });
  });
  it('round trips recognized drawer and workspace preferences without copying other stored values', () => {
    const layout = { 'sc.panel.editor.width': '922', 'sc.term.ratio.host-1.columns': '60', 'sc.term.ratio.host-1.rows': '40',
      'sc.fm.split': '25', 'sc.sidebar.w': '320', 'sc.navHidden': '0', 'sc.opaque': '1', 'sc.homeView': 'experiments',
      'sc.history.range': '604800000', 'sc.gpu.matrix': 'true' };
    const copy = exportPresentationBackup(storage({ ...layout, 'sc.term.output.host-1': 'no', 'sc.panel.unknown.width': '520' }));
    expect(copy).toEqual(layout);
    const fresh = storage();
    const undo = importPresentationBackup(fresh, copy);
    expect(exportPresentationBackup(fresh)).toEqual(layout);
    undo(); expect(fresh.length).toBe(0);
    for (const item of [{ 'sc.panel.transfer.width': '380' }, { 'sc.panel.editor.width': '2000' }, { 'sc.opaque': 'true' },
      { 'sc.term.ratio.gpu.rows': '19' }, { 'sc.fm.split': '81' }, { 'sc.homeView': 'files' }, { 'sc.history.range': '2' }]) {
      expect(() => validatePresentationBackup(item)).toThrow();
    }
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
