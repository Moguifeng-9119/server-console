import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AlertRecord, HistoryPoint, AuditEntry, Server, ServerConfig, SnapshotPayload, Toast } from './types';
import { api, isElectron } from './api';
import i18n, { initializationWarning } from './i18n';
import { appendSample, normalizeHistory } from './history';
import { telemetryStore } from './telemetry/store';
import { gpuInterval, gpuMetricAvailable, isFreshGpu, isFreshSample } from './resources';
import { alertTemperature, inRange, isThresholds, readPreference, refreshIntervals, savePreference, type Thresholds } from './telemetry/preferences';
import { settlePresentationImport } from './telemetry/config-backup';

export type ThemeMode = 'system' | 'light' | 'dark';
export type Density = 'compact' | 'default' | 'comfy';
function loadPref<T>(key: string, fallback: T, isValid: (v: unknown) => boolean): T {
  try {
    const raw = readPreference(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return isValid(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
type NewServer = Partial<ServerConfig> & { password?: string; passphrase?: string };

export interface AddResult {
  ok: boolean;
  created?: ServerConfig;
  error?: string;
}

interface Store {
  servers: Server[];
  sampleNow: number;
  configs: ServerConfig[];
  configsReady: boolean;
  demo: boolean;
  setDemo: (v: boolean) => void;
  hasApi: boolean;
  refresh: () => Promise<void>;
  addServer: (cfg: NewServer) => Promise<AddResult>;
  removeServer: (id: string) => Promise<void>;
  testServer: (cfg: NewServer) => Promise<{ ok: boolean; error?: string; gpus?: number; processes?: number }>;
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  density: Density;
  setDensity: (d: Density) => void;
  thresholds: Thresholds;
  setThresholds: (t: Thresholds) => void;
  refreshMs: number;
  setRefreshMs: (n: number) => void;
  alertsEnabled: boolean;
  setAlertsEnabled: (b: boolean) => void;
  tempAlert: number;
  setTempAlert: (n: number) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
  alertRecords: AlertRecord[];
  pushToast: (t: Omit<Toast, 'id'>) => void;
  audit: AuditEntry[];
  histories: Record<string, HistoryPoint[]>;
  kill: (serverId: string, pid: number, signal: 'TERM' | 'KILL', expectedStartTicks?: string) => void;
  restartService: (serverId: string, service: string) => void;
  colorOf: (pct: number) => string;
}

const Ctx = createContext<Store | null>(null);
type Controls = Pick<Store, 'configs' | 'pushToast' | 'demo' | 'refreshMs' | 'tempAlert' | 'colorOf' | 'kill' | 'restartService'>;
const ControlsCtx = createContext<Controls | null>(null);

function nowTime() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [sampleNow, setSampleNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setSampleNow(Date.now()), 5000); return () => clearInterval(timer); }, []);
  const [demo, setDemo] = useState(!isElectron);
  const [demoServers, setDemoServers] = useState<Server[]>([]);
  const mockRef = useRef<typeof import('./mock') | null>(null);
  const [configs, setConfigs] = useState<ServerConfig[]>([]);
  const [configsReady, setConfigsReady] = useState(!isElectron);
  const configRevision = useRef(0);
  const configured = useRef<ServerConfig[]>([]);
  const bufferedSnapshots = useRef(new Map<string, SnapshotPayload>());
  const [snaps, setSnaps] = useState<Record<string, SnapshotPayload>>({});
  const [histories, setHistories] = useState<Record<string, HistoryPoint[]>>({});
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const v = readPreference('sc.theme.user');
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'light';
  });
  const [density, setDensity] = useState<Density>(() => {
    const v = readPreference('sc.density.user');
    return v === 'compact' || v === 'comfy' || v === 'default' ? v : 'default';
  });
  const [thresholds, setThresholdsState] = useState<Thresholds>(() =>
    loadPref('sc.thresholds', { warn: 50, high: 75, crit: 90 }, isThresholds),
  );
  const [refreshMs, setRefreshMsState] = useState<number>(() =>
    loadPref('sc.refreshMs', 2000, (v) => typeof v === 'number' && refreshIntervals.includes(v)),
  );
  const [alertsEnabled, setAlertsEnabledState] = useState<boolean>(() =>
    loadPref('sc.alertsEnabled', true, (v) => typeof v === 'boolean'),
  );
  const [tempAlert, setTempAlertState] = useState<number>(() =>
    loadPref('sc.tempAlert', 85, (v) => inRange(v, alertTemperature)),
  );
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [alertRecords, setAlertRecords] = useState<AlertRecord[]>([]);
  const dismissToast = useCallback((id: number) => setToasts((prev) => prev.filter((item) => item.id !== id)), []);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const seq = useRef(1);
  const languageWarningShown = useRef(false);
  const knownAlerts = useRef<Set<string>>(new Set());

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme;
      document.documentElement.dataset.theme = resolved;
      void api?.setTitleBarTheme(resolved);
    };
    apply();
    if (theme !== 'system') return;
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);

  // 仅在用户主动切换时记忆，避免启动时把默认值写成“脏偏好”
  const selectTheme = useCallback((t: ThemeMode) => {
    setTheme(t);
    savePreference('sc.theme.user', t);
  }, []);
  const selectDensity = useCallback((d: Density) => {
    setDensity(d);
    savePreference('sc.density.user', d);
  }, []);

  // 设置持久化：与主题/密度同策略，只信自己写入的值
  const setThresholds = useCallback((t: Thresholds) => {
    if (!isThresholds(t)) return;
    setThresholdsState(t);
    savePreference('sc.thresholds', JSON.stringify(t));
  }, []);
  const setRefreshMs = useCallback((n: number) => {
    if (!refreshIntervals.includes(n)) return;
    setRefreshMsState(n);
    savePreference('sc.refreshMs', JSON.stringify(n));
  }, []);
  const setAlertsEnabled = useCallback((b: boolean) => {
    setAlertsEnabledState(b);
    savePreference('sc.alertsEnabled', JSON.stringify(b));
  }, []);
  const setTempAlert = useCallback((n: number) => {
    if (!inRange(n, alertTemperature)) return;
    setTempAlertState(n);
    savePreference('sc.tempAlert', JSON.stringify(n));
  }, []);

  const pushToast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = seq.current++;
    setToasts((prev) => [...prev.slice(-1), { ...t, id }]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 4500);
  }, []);

  useEffect(() => {
    let lastWarning = 0;
    const warn = () => {
      if (Date.now() - lastWarning < 4500) return;
      lastWarning = Date.now();
      pushToast({ level: 'warn', title: i18n.t('shell.storageWarning') });
    };
    window.addEventListener('sc:preference-write-failed', warn);
    return () => window.removeEventListener('sc:preference-write-failed', warn);
  }, [pushToast]);

  useEffect(() => {
    if (initializationWarning && !languageWarningShown.current) {
      languageWarningShown.current = true;
      pushToast({ level: 'error', title: i18n.t('backend.error'), detail: initializationWarning });
    }
  }, [pushToast]);

  const refresh = useCallback(async () => {
    if (!api) return;
    const revision = ++configRevision.current;
    const list = await api.listServers();
    if (revision !== configRevision.current) return;
    const invalidated = new Set<string>();
    for (const previous of configured.current) {
      const next = list.find((row) => row.id === previous.id);
      if (!next || ['host', 'port', 'username', 'proxyJump'].some((key) => previous[key as keyof ServerConfig] !== next[key as keyof ServerConfig])) {
        invalidated.add(previous.id);
        bufferedSnapshots.current.delete(previous.id);
        telemetryStore.remove(previous.id);
        serverCache.current.delete(previous.id);
      }
    }
    if (invalidated.size) {
      setSnaps((values) => Object.fromEntries(Object.entries(values).filter(([id]) => !invalidated.has(id))));
      setHistories((values) => Object.fromEntries(Object.entries(values).filter(([id]) => !invalidated.has(id))));
      setAlertRecords((records) => records.filter((record) => !invalidated.has(record.serverId)));
      knownAlerts.current = new Set([...knownAlerts.current].filter((key) => !invalidated.has(key.slice(key.indexOf(':') + 1))));
    }
    configured.current = list;
    setConfigs(list);
    setConfigsReady(true);
  }, []);

  useEffect(() => api?.onImportResult?.((result) => {
    try { settlePresentationImport(localStorage, result); } catch (error) { pushToast({ level: 'error', title: i18n.t('backend.error'), detail: String(error) }); }
    if (result.status === 'committed') void refresh().catch((error) => pushToast({ level: 'error', title: i18n.t('backend.error'), detail: String(error) }));
    pushToast({ level: result.status === 'committed' ? 'info' : 'error', title: i18n.t(result.status === 'committed' ? 'features.backupImportedRestart' : 'backend.error'), detail: result.error });
  }), [refresh, pushToast]);

  useEffect(() => {
    if (!api) return;
    void api.workbenchRequest<Array<{ operationId: string; status: string }>>({ operation: 'backupResults' }).then((result) => {
      if (!result.ok || !Array.isArray(result.data)) return;
      for (const receipt of result.data) settlePresentationImport(localStorage, receipt);
    }).catch((error) => pushToast({ level: 'error', title: i18n.t('backend.error'), detail: String(error) }));
  }, [pushToast]);

  // 首次加载：有真实服务器配置就切到实数据，否则停在演示数据；同时回读上次会话的审计日志
  useEffect(() => {
    if (!api) return;
    const fail = (error: unknown) => pushToast({ level: 'error', title: i18n.t('backend.error'), detail: String(error) });
    void refresh().catch(fail);
    api.auditList().then((list) => {
      if (list.length) setAudit(list.map((e, i) => ({ ...e, id: -(i + 1) }))); // 负数 id 与本次会话的内存 id 区分
    }).catch(fail);
  }, [refresh, pushToast]);

  // 审计：写内存视图 + 落盘（userData/audit.log，重启不丢）
  const logAudit = useCallback(
    (entry: { server: string; action: string; target: string; result: 'ok' | 'failed' }) => {
      const full: AuditEntry = { ...entry, id: seq.current++, time: nowTime() };
      setAudit((prev) => [full, ...prev].slice(0, 50));
      api?.auditAppend({ time: full.time, server: entry.server, action: entry.action, target: entry.target, result: entry.result });
    },
    [],
  );

  // 订阅主进程采集结果
  useEffect(() => {
    if (!api || demo) return;
    const pendingSnapshots = bufferedSnapshots.current;
    const flushSnapshots = () => {
      if (!pendingSnapshots.size) return;
      const values = [...pendingSnapshots.values()]; pendingSnapshots.clear();
      setSnaps((previous) => { const next = { ...previous }; for (const sample of values) next[sample.id] = sample; return next; });
      setHistories((previous) => {
        const next = { ...previous };
        for (const sample of values) {
          const health = sample.monitoring?.laneHealth as Record<string, { healthy?: boolean }> | undefined;
          if (health?.gpu?.healthy === false || health?.legacy?.healthy === false || sample.laneTimestamps && !sample.laneTimestamps.gpu) continue;
          const valid = sample.gpus.filter((gpu) => !gpu.unavailableMetrics?.includes('util') && Number.isFinite(gpu.util));
          const value = valid.length === sample.gpus.length && valid.length ? valid.reduce((sum, gpu) => sum + gpu.util, 0) / valid.length : null;
          next[sample.id] = appendSample(next[sample.id] || [], { at: sample.laneTimestamps?.gpu || sample.collectedAt || Date.now(), value });
        }
        return next;
      });
    };
    const seen = new Set<string>();
    const timer = setInterval(flushSnapshots, Math.min(1000, refreshMs));
    const offReset = api.onTelemetryReset?.((id) => {
      seen.delete(id); pendingSnapshots.delete(id);
      telemetryStore.remove(id); serverCache.current.delete(id);
      setSnaps((prev) => { const next = { ...prev }; delete next[id]; return next; });
      setHistories((prev) => { const next = { ...prev }; delete next[id]; return next; });
      setAlertRecords((prev) => prev.filter((record) => record.serverId !== id));
      knownAlerts.current = new Set([...knownAlerts.current].filter((key) => key.slice(key.indexOf(':') + 1) !== id));
    });
    const offSnap = api.onSnapshot((s) => {
      const sample = { ...s, collectedAt: s.collectedAt || Date.now() };
      telemetryStore.ingestSnapshot(sample); pendingSnapshots.set(s.id, sample);
      if (!seen.has(s.id)) { seen.add(s.id); flushSnapshots(); }
    });
    const offStatus = api.onStatus((st) => {
      if (st.status === 'online' && st.lane) {
        const patch = telemetryStore.failLane(st.id, st.lane, st.laneHealth);
        const pending = pendingSnapshots.get(st.id);
        if (pending) pendingSnapshots.set(st.id, { ...pending, ...patch });
        setSnaps((prev) => prev[st.id] ? { ...prev, [st.id]: { ...prev[st.id], ...patch } } : prev);
        if (st.lane === 'gpu' || st.lane === 'legacy') {
          setHistories((prev) => ({ ...prev, [st.id]: appendSample(prev[st.id] || [], { at: Date.now(), value: null }) }));
        }
        return;
      }
      seen.delete(st.id);
      pendingSnapshots.delete(st.id); telemetryStore.updateStatus(st.id, st.status as SnapshotPayload['status'], st.error);
      setHistories((prev) => ({ ...prev, [st.id]: appendSample(prev[st.id] || [], { at: Date.now(), value: null }) }));
      setSnaps((prev) => {
        const cur = prev[st.id];
        return {
          ...prev,
          [st.id]: {
            id: st.id,
            status: st.status as SnapshotPayload['status'],
            error: st.error,
            gpus: cur?.gpus ?? [],
            processes: cur?.processes ?? [],
            cpuCores: cur?.cpuCores ?? 0,
            cpuUsage: null,
            collectedAt: cur?.collectedAt,
            loadAvg: cur?.loadAvg ?? [0, 0, 0],
            memUsed: cur?.memUsed ?? 0,
            memTotal: cur?.memTotal ?? 0,
            swapUsed: cur?.swapUsed ?? 0,
            swapTotal: cur?.swapTotal ?? 0,
          },
        };
      });
    });
    return () => {
      clearInterval(timer); offSnap(); offReset?.();
      flushSnapshots();
      offStatus();
    };
  }, [demo, refreshMs]);

  // Only the small recent overview sparkline is restored here. Persistent
  // monitoring is collected and written independently by the main worker.
  useEffect(() => {
    if (!api || demo) return;
    const a = api;
    a.historyLoad().then((saved) => {
      if (saved && Object.keys(saved).length) setHistories((prev) => {
        const next = { ...prev };
        for (const [id, values] of Object.entries(saved)) next[id] = normalizeHistory([...(values || []), ...(prev[id] || [])]);
        return next;
      });
    }).catch((error) => pushToast({level: 'error', title: i18n.t('workbench.historySaveFail'), detail: String(error)}));
    return a.onHistoryError?.(({ error }) => pushToast({ level: 'error', title: i18n.t('workbench.historySaveFail'), detail: error }));
  }, [demo, pushToast]);

  useEffect(() => {
    if (!api || demo) return;
    api.setInterval(refreshMs);
  }, [refreshMs, demo]);

  // 演示数据：懒加载 mock 模块（不进生产包）+ 模拟轮询
  useEffect(() => {
    if (!demo) return;
    import('./mock').then((m) => {
      mockRef.current = m;
      setDemoServers(m.createServers());
    });
  }, [demo]);

  useEffect(() => {
    if (!demo) return;
    const timer = setInterval(() => {
      const m = mockRef.current;
      if (m) setDemoServers((prev) => prev.map(m.tick));
    }, refreshMs);
    return () => clearInterval(timer);
  }, [demo, refreshMs]);

  const serverCache = useRef(new Map<string, { config: ServerConfig; snapshot: SnapshotPayload | undefined; history: HistoryPoint[] | undefined; value: Server }>());
  const servers = useMemo<Server[]>(() => {
    if (demo) return demoServers;
    return configs.map((c) => {
      const s = snaps[c.id];
      const cached = serverCache.current.get(c.id);
      if (cached?.config === c && cached.snapshot === s && cached.history === histories[c.id]) return cached.value;
      const value: Server = {
        id: c.id,
        name: c.name,
        host: `${c.username}@${c.host}`,
        group: c.group,
        status: s?.status ?? 'offline',
        gpus: s?.gpus ?? [],
        processes: s?.processes ?? [],
        gpuProcessesAvailable: s?.gpuProcessesAvailable,
        history: (histories[c.id] ?? []).flatMap((point) => point.value == null ? [] : [point.value]),
        collectedAt: s?.collectedAt,
        laneTimestamps: s?.laneTimestamps,
        monitoring: s?.monitoring,
        cpuCores: s?.cpuCores ?? 0,
        cpuUsage: s?.cpuUsage ?? null,
        loadAvg: s?.loadAvg ?? [0, 0, 0],
        memUsed: s?.memUsed ?? 0,
        memTotal: s?.memTotal ?? 0,
        swapUsed: s?.swapUsed ?? 0,
        swapTotal: s?.swapTotal ?? 0,
      };
      serverCache.current.set(c.id, { config: c, snapshot: s, history: histories[c.id], value });
      return value;
    });
  }, [demo, demoServers, configs, snaps, histories]);
  const serversRef = useRef(servers);
  serversRef.current = servers;

  useEffect(() => {
    if (!demo) return;
    const at = Date.now();
    setHistories((prev) => {
      const next = { ...prev };
      for (const s of demoServers) next[s.id] = appendSample(prev[s.id] || [], {
        at, value: s.status === 'online' && s.gpus.length ? s.gpus.reduce((sum, g) => sum + g.util, 0) / s.gpus.length : null,
      });
      return next;
    });
  }, [demo, demoServers]);

  // One summary per polling cycle; detailed active/resolved records remain available.
  useEffect(() => {
    if (!alertsEnabled) return;
    const keys = new Set<string>();
    for (const s of servers) {
      if (s.monitoring?.mode === 'headless' && (s.monitoring.alertsManaged || s.monitoring.sourceError)) {
        for (const key of knownAlerts.current) if (key.slice(key.indexOf(':') + 1) === s.id) keys.add(key);
        continue;
      }
      if (s.status !== 'online') {
        if (s.collectedAt) keys.add('offline:' + s.id);
        for (const key of knownAlerts.current) if (key.slice(key.indexOf(':') + 1) === s.id && !key.startsWith('offline:')) keys.add(key);
        continue;
      }
      const assess = (type: string, values: (boolean | null)[]) => {
        const key = type + ':' + s.id;
        if (values.includes(true) || (values.includes(null) && knownAlerts.current.has(key))) keys.add(key);
      };
      const fresh = isFreshSample(s, demo, refreshMs, sampleNow);
      const interval = gpuInterval(s, refreshMs);
      const valid = (gpu: Server['gpus'][number]) => fresh && (demo || isFreshGpu(gpu, interval, sampleNow));
      assess('temp', fresh ? s.gpus.map((gpu) => valid(gpu) && gpuMetricAvailable(gpu, 'temp') ? gpu.temp! >= tempAlert : null) : [null]);
      assess('vram', fresh ? s.gpus.map((gpu) => valid(gpu) && gpu.memTotal > 0 && gpuMetricAvailable(gpu, 'memTotal') && gpuMetricAvailable(gpu, 'memUsed')
        ? gpu.memUsed / gpu.memTotal * 100 >= thresholds.crit : null) : [null]);
      assess('zombie', [isFreshSample(s, demo, refreshMs, sampleNow, 'processes') ? s.processes.some((p) => p.state === 'Z') : null]);
    }
    const at = Date.now();
    const newRecords: AlertRecord[] = [];
    for (const key of keys) {
      if (knownAlerts.current.has(key)) continue;
      const separator = key.indexOf(':');
      const type = key.slice(0, separator), serverId = key.slice(separator + 1);
      const server = servers.find((s) => s.id === serverId);
      if (server) newRecords.push({ id: key + ':' + at, type, serverId, serverName: server.name, createdAt: at });
    }
    const resolved = [...knownAlerts.current].some((key) => !keys.has(key));
    if (newRecords.length || resolved) setAlertRecords((prev) => [
      ...newRecords,
      ...prev.map((item) => !item.resolvedAt && !keys.has(item.type + ':' + item.serverId) && (item.type === 'offline' || servers.find((server) => server.id === item.serverId)?.status === 'online') ? { ...item, resolvedAt: at } : item),
    ].slice(0, 100));
    if (newRecords.length && !demo) {
      const title = i18n.t('workbench.alertSummary', { n: newRecords.length });
      const body = [...new Set(newRecords.map((item) => item.serverName))].join(', ');
      pushToast({ level: 'warn', title, detail: body });
      void api?.notify(title, body);
      for (const item of newRecords) {
        void api?.webhookQueue({ id: item.id, serverId: item.serverId, title: i18n.t('workbench.alert_' + item.type), body: item.serverName })
          .then((result) => { if (result?.ok === false) throw new Error(result.error); })
          .catch((error) => pushToast({ level: 'warn', title: i18n.t('features.notificationNotDelivered'), detail: String(error) }));
      }
    }
    knownAlerts.current = keys;
  }, [servers, demo, refreshMs, sampleNow, alertsEnabled, thresholds.crit, tempAlert, pushToast]);

  const addServer = useCallback(async (cfg: NewServer): Promise<AddResult> => {
    if (!api) return { ok: false, error: i18n.t('state.desktopOnly') };
    try {
      const res = await api.addServer(cfg);
      if (!res?.ok) return { ok: false, error: res?.error || i18n.t('workbench.noOutput') };
      await refresh();
      setDemo(false);
      return { ok: true, created: res.server };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }, [refresh]);

  const removeServer = useCallback(async (id: string) => {
    if (!api) return;
    await api.removeServer(id);
    await refresh();
  }, [refresh]);

  const testServer = useCallback(async (cfg: NewServer) => {
    if (!api) return { ok: false, error: i18n.t('state.desktopOnly') };
    return api.testServer(cfg);
  }, []);

  const kill = useCallback(
    (serverId: string, pid: number, signal: 'TERM' | 'KILL', expectedStartTicks?: string) => {
      const s = serversRef.current.find((x) => x.id === serverId);
      const target = s?.processes.find((p) => p.pid === pid);
      const action = signal === 'KILL' ? 'kill -9' : 'kill -15';
      if (!demo) {
        if (!api) return;
        const failed = (detail?: string) => {
          pushToast({ level: 'error', title: i18n.t('state.killFail', { pid }), detail });
          logAudit({ server: s?.name ?? serverId, action, target: String(pid), result: 'failed' });
        };
        api.kill(serverId, pid, signal, expectedStartTicks).then((res) => {
          if (!res.ok) return failed(res.error);
          pushToast({ level: 'info', title: i18n.t('state.sigSent', { signal, pid }), detail: s?.name ?? '' });
          logAudit({
            server: s?.name ?? serverId,
            action,
            target: `${pid} ${target?.command.slice(0, 40) ?? ''}`,
            result: 'ok',
          });
        }, (error) => failed(String(error)));
        return;
      }
      if (!s || !target) {
        pushToast({ level: 'error', title: i18n.t('state.procGone', { pid }), detail: i18n.t('state.procGoneDetail') });
        return;
      }
      const m = mockRef.current;
      if (m) setDemoServers((prev) => prev.map((x) => (x.id === serverId ? m.killProcess(x, pid) : x)));
      setAudit((prev) => [
        { id: seq.current++, time: nowTime(), server: s.name, action, target: `${pid} ${target.command.slice(0, 40)}`, result: 'ok' as const },
        ...prev,
      ].slice(0, 50));
      pushToast({ level: 'info', title: i18n.t('state.sigSent', { signal, pid }), detail: `${s.name} · ${target.user}` });
    },
    [demo, pushToast, logAudit],
  );

  const restartService = useCallback(
    (serverId: string, service: string) => {
      const s = serversRef.current.find((x) => x.id === serverId);
      const log = (result: 'ok' | 'failed', detail?: string) => {
        logAudit({ server: s?.name ?? serverId, action: 'systemctl restart', target: service, result });
        if (result === 'ok') pushToast({ level: 'info', title: i18n.t('state.restarting', { service }), detail: s?.name });
        else pushToast({ level: 'error', title: i18n.t('state.restartFail', { service }), detail });
      };
      if (!demo && api) {
        api.restartService(serverId, service).then(
          (res) => res.ok ? log('ok') : log('failed', res.error),
          (error) => log('failed', String(error)),
        );
        return;
      }
      if (!s) return;
      log('ok');
    },
    [demo, pushToast, logAudit],
  );

  const colorOf = useCallback(
    (pct: number) => {
      if (pct >= thresholds.crit) return 'var(--crit)';
      if (pct >= thresholds.high) return 'var(--high)';
      if (pct >= thresholds.warn) return 'var(--warn)';
      return 'var(--text)';
    },
    [thresholds],
  );

  const value = useMemo<Store>(
    () => ({
      servers,
      sampleNow,
      configs,
      configsReady,
      demo,
      setDemo,
      hasApi: isElectron,
      refresh,
      addServer,
      removeServer,
      testServer,
      theme,
      setTheme: selectTheme,
      density,
      setDensity: selectDensity,
      thresholds,
      setThresholds,
      refreshMs,
      setRefreshMs,
      alertsEnabled,
      setAlertsEnabled,
      tempAlert,
      setTempAlert,
      toasts,
      dismissToast,
      alertRecords,
      pushToast,
      audit,
      histories,
      kill,
      restartService,
      colorOf,
    }),
    [
      servers,
      sampleNow,
      configs,
      configsReady,
      demo,
      refresh,
      addServer,
      removeServer,
      testServer,
      theme,
      selectTheme,
      density,
      selectDensity,
      thresholds,
      setThresholds,
      refreshMs,
      setRefreshMs,
      alertsEnabled,
      setAlertsEnabled,
      tempAlert,
      setTempAlert,
      toasts,
      dismissToast,
      alertRecords,
      pushToast,
      audit,
      histories,
      kill,
      restartService,
      colorOf,
    ],
  );

  const controls = useMemo<Controls>(() => ({ configs, pushToast, demo, refreshMs, tempAlert, colorOf, kill, restartService }),
    [configs, pushToast, demo, refreshMs, tempAlert, colorOf, kill, restartService]);
  return <Ctx.Provider value={value}><ControlsCtx.Provider value={controls}>{children}</ControlsCtx.Provider></Ctx.Provider>;
}

export function useStoreControls() {
  const value = useContext(ControlsCtx);
  if (!value) throw new Error('useStoreControls must be used inside StoreProvider');
  return value;
}

export function useStore() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore must be used inside StoreProvider');
  return v;
}
