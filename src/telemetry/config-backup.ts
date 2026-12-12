import { alertTemperature, drawerMax, drawerMin, drawerWidths, historyRanges, inRange, isSessionNames, isThresholds, panelChoices, refreshIntervals, sidebarLimits, splitLimits } from './preferences';

// Only presentation preferences belong in a configuration backup. Session output,
// commands, authentication and arbitrary storage keys are deliberately excluded.
const toggle = (value: string) => value === '0' || value === '1';
const numeric = (value: string, limits: { min: number; max: number }) =>
  /^\d+$/.test(value) && inRange(Number(value), limits);
const preferenceValidators: Record<string, (value: string) => boolean> = {
  'sc.theme.user': (v) => ['light', 'dark', 'system'].includes(v),
  'sc.density.user': (v) => ['compact', 'comfy', 'default'].includes(v),
  'sc.lang': (v) => ['en', 'zh-CN', 'zh-TW', 'de', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'ru'].includes(v),
  'sc.refreshMs': (v) => refreshIntervals.some((interval) => String(interval) === v),
  'sc.thresholds': (v) => isThresholds(JSON.parse(v)),
  'sc.tempAlert': (v) => numeric(v, alertTemperature),
  'sc.opaque': (value) => Object.values(panelChoices).some((v) => v === value),
  'sc.navHidden': toggle,
  'sc.sidebar.w': (v) => numeric(v, sidebarLimits),
  'sc.fm.split': (v) => numeric(v, splitLimits),
  'sc.history.range': (v) => historyRanges.some((interval) => String(interval) === v),
  'sc.gpu.matrix': (v) => v === 'true' || v === 'false',
  'sc.homeView': (v) => v === 'resources' || v === 'experiments',
};
for (const id of Object.keys(drawerWidths) as Array<keyof typeof drawerWidths>) {
  preferenceValidators['sc.panel.' + id + '.width'] = (value) => numeric(value, { min: drawerMin(id), max: drawerMax });
}
function preferenceValidator(key: string) {
  if (Object.prototype.hasOwnProperty.call(preferenceValidators, key)) return preferenceValidators[key];
  if (/^sc\.term\.layout\.[\w-]{1,120}$/.test(key)) return (v: string) => ['single', 'columns', 'rows'].includes(v);
  if (/^sc\.term\.ratio\.[\w-]{1,120}\.(columns|rows)$/.test(key)) return (v: string) => numeric(v, splitLimits);
  if (/^sc\.term\.names\.[\w-]{1,120}$/.test(key)) return (v: string) => isSessionNames(JSON.parse(v));
}
type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export function validatePresentationBackup(value: unknown): Record<string, string> {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid presentation preferences');
  const entries = Object.entries(value);
  if (entries.length > 2000) throw new Error('Too many presentation preferences');
  const result: Record<string, string> = {};
  for (const [key, text] of entries) {
    if (typeof text !== 'string' || text.length > 32768) throw new Error('Invalid presentation preference');
    const validator = preferenceValidator(key);
    if (!validator) throw new Error('Unsupported presentation preference: ' + key);
    if (!validator(text)) throw new Error('Invalid preference: ' + key);
    result[key] = text;
  }
  return result;
}

export function exportPresentationBackup(storage: StorageAccess): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && preferenceValidator(key)) {
      const value = storage.getItem(key); if (value !== null) values[key] = value;
    }
  }
  return validatePresentationBackup(values);
}

export function importPresentationBackup(storage: StorageAccess, value: unknown): () => void {
  const values = validatePresentationBackup(value);
  const previous: Array<[string, string | null]> = [];
  const rollback = () => {
    // Undo in reverse write order so each intermediate state also fits the quota.
    for (let i = previous.length - 1; i >= 0; i--) {
      const [key, text] = previous[i];
      if (text === null) storage.removeItem(key); else storage.setItem(key, text);
    }
  };
  try {
    for (const [key, text] of Object.entries(values)) {
      const before = storage.getItem(key);
      if (before === text) continue;
      storage.setItem(key, text);
      previous.push([key, before]);
    }
  } catch (error) { rollback(); throw error; }
  return rollback;
}

export type ImportReceipt = { operationId: string; status: string };
export function stagePresentationImport(storage: StorageAccess, operationId: string, value: unknown): void {
  if (!/^[\w-]{1,100}$/.test(operationId)) throw new Error('Invalid import operation ID');
  storage.setItem('sc.pendingImport.' + operationId, JSON.stringify(validatePresentationBackup(value)));
}
export function settlePresentationImport(storage: StorageAccess, receipt: ImportReceipt): boolean {
  if (!/^[\w-]{1,100}$/.test(receipt.operationId)) return false;
  const key = 'sc.pendingImport.' + receipt.operationId, raw = storage.getItem(key);
  if (raw === null || !['committed', 'failed'].includes(receipt.status)) return false;
  if (receipt.status === 'committed') importPresentationBackup(storage, JSON.parse(raw));
  storage.removeItem(key);
  return receipt.status === 'committed';
}

export async function recoverPresentationImports(storage: StorageAccess, receipts: () => Promise<ImportReceipt[]>, timeoutMs = 4000) {
  const pending = new Set<string>();
  for (let i = 0; i < storage.length; i++) {
    const match = /^sc\.pendingImport\.([\w-]{1,100})$/.exec(storage.key(i) || '');
    if (match) pending.add(match[1]);
  }
  if (!pending.size) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let results: ImportReceipt[];
  try {
    results = await Promise.race([receipts(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Configuration import lookup timed out')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
  // Receipts are newest first. Apply one atomic set so an older change cannot
  // overwrite a newer one on retry if storage fills during the restore.
  const committed: string[] = [];
  const changes: Record<string, string> = {};
  for (const receipt of results) {
    if (!pending.has(receipt?.operationId) || !['committed', 'failed'].includes(receipt.status)) continue;
    const key = 'sc.pendingImport.' + receipt.operationId;
    if (receipt.status === 'committed') {
      const raw = storage.getItem(key);
      if (raw === null) continue;
      try {
        const settings = validatePresentationBackup(JSON.parse(raw));
        for (const [name, value] of Object.entries(settings)) changes[name] ??= value;
      } catch { continue; }
      committed.push(key);
    } else storage.removeItem(key);
    pending.delete(receipt.operationId);
  }
  if (committed.length) importPresentationBackup(storage, changes);
  for (const key of committed.reverse()) storage.removeItem(key);
  if (pending.size) throw new Error('Missing or invalid configuration import result');
  return committed.length > 0;
}
