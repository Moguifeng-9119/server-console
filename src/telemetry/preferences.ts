export type Thresholds = { warn: number; high: number; crit: number };
export const refreshIntervals = [200, 500, 1000, 2000, 5000, 10000];
export const historyRanges = [1800000, 3600000, 43200000, 86400000, 604800000];
export const alertTemperature = { min: 50, max: 110 };
export const thresholdLimits = { min: 10, max: 100 };
export const sidebarLimits = { min: 180, max: 480, initial: 224 };
export const splitLimits = { min: 20, max: 80, initial: 50 };
export const drawerWidths = { settings: 680, commands: 540, workspace: 580, alerts: 500, transfer: 860, mlflow: 740, gpuProcesses: 800, source: 540, editor: 1040, slurm: 720, queue: 640 };
export const drawerMin = (id: keyof typeof drawerWidths) => id === 'transfer' ? 520 : 380;
export const drawerMax = 1800;
// The original Reduce transparency switch stored 1 for solid panels.
// With the switch off (0), panels followed the system preference.
export const panelChoices = { system: '0', glass: 'glass', solid: '1' } as const;
export type PanelMaterial = keyof typeof panelChoices;

export function panelMaterial(value: string | null): PanelMaterial {
  if (value === panelChoices.solid) return 'solid';
  if (value === panelChoices.glass) return 'glass';
  return 'system';
}

export function applyPanelMaterial(mode: PanelMaterial) {
  document.documentElement.dataset.material = mode;
}

export const inRange = (value: unknown, limits: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= limits.min && value <= limits.max;

export function isThresholds(value: unknown): value is Thresholds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { warn, high, crit } = value as Partial<Thresholds>;
  return Object.keys(value).length === 3 && inRange(warn, thresholdLimits) && inRange(high, thresholdLimits)
    && inRange(crit, thresholdLimits) && warn < high && high < crit;
}

export function readPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); return true; }
  catch {
    // Keep the current session usable if the local profile is out of space.
    queueMicrotask(() => window.dispatchEvent(new Event('sc:preference-write-failed')));
    return false;
  }
}

export function readSessionNames(raw: string | null): Record<string, string> {
  if (!raw) return {};
  let names: unknown;
  try { names = JSON.parse(raw); } catch { return {}; }
  return isSessionNames(names) ? names : {};
}

export function isSessionNames(names: unknown): names is Record<string, string> {
  if (!names || typeof names !== 'object' || Array.isArray(names)) return false;
  const entries = Object.entries(names);
  return entries.length <= 100 && entries.every(([id, name]) => /^[\w-]{1,120}$/.test(id) && typeof name === 'string' && name.length <= 80);
}
