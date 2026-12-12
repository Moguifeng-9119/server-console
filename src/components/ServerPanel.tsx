import { lazy, Suspense, memo, useLayoutEffect, useEffect, useMemo, useState, useRef } from 'react';
import { useStoreControls } from '../state';
import { useTranslation } from 'react-i18next';
import { freeGiB, gpuOwners, displaySample, gpuMetricAvailable } from '../resources';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { api } from '../api';
import type { ProcessItem, Server } from '../types';
import { ContextMenu } from './ContextMenu';
import { HistoryPanel } from './HistoryPanel';
import { readPreference, savePreference } from '../telemetry/preferences';
import { useLiveServer } from '../telemetry/store';

const GpuProcessDrawer = lazy(() => import('./GpuProcessDrawer'));

type SortKey = 'pid' | 'user' | 'cpu' | 'mem' | 'rssMb' | 'state' | 'command';

function KpiStrip({ s, system, processes }: { s: Server; system: boolean; processes: boolean }) {
  const { colorOf } = useStoreControls();
  const { t } = useTranslation();
  const knownUtil = s.gpus.filter((g) => gpuMetricAvailable(g, 'util'));
  const knownMemory = s.gpus.filter((g) => Number.isFinite(freeGiB(g)));
  const avg = knownUtil.length ? knownUtil.reduce((a, g) => a + g.util, 0) / knownUtil.length : null;
  const vram =
    (knownMemory.reduce((a, g) => a + g.memUsed, 0) / (knownMemory.reduce((a, g) => a + g.memTotal, 0) || 1)) * 100;
  const zombies = s.processes.filter((p) => p.state === 'Z').length;
  const cpu = system && s.cpuUsage != null && Number.isFinite(s.cpuUsage) ? s.cpuUsage : null;
  const memory = system && s.memTotal > 0 && s.memUsed >= 0 && s.memUsed <= s.memTotal;
  const cells: Array<{ k: string; v: string; color?: string }> = [
    { k: t('kpi.processes'), v: processes ? String(s.processes.length) : '—' },
    { k: t('kpi.zombies'), v: processes ? String(zombies) : '—', color: processes && zombies ? 'var(--crit)' : undefined },
    { k: t('kpi.avgGpu'), v: avg == null ? '—' : `${Math.round(avg)}%`, color: avg == null ? undefined : colorOf(avg) },
    { k: t('kpi.vram'), v: knownMemory.length ? `${Math.round(vram)}%` : '—', color: knownMemory.length ? colorOf(vram) : undefined },
    { k: t('kpi.load'), v: system && Number.isFinite(s.loadAvg[0]) ? s.loadAvg[0].toFixed(1) : '—' },
    { k: t('kpi.cpu', { cores: s.cpuCores || '—' }), v: cpu == null ? '—' : `${cpu}%`, color: cpu == null ? undefined : colorOf(cpu) },
    { k: t('kpi.mem'), v: memory ? `${Math.round(s.memUsed)}/${Math.round(s.memTotal)}G` : '—', color: memory ? colorOf((s.memUsed / s.memTotal) * 100) : undefined },
    { k: t('kpi.swap'), v: system && s.swapTotal >= 0 && s.swapUsed >= 0 && s.swapUsed <= s.swapTotal ? `${s.swapUsed}/${s.swapTotal}G` : '—' },
  ];
  return (
    <div className="kpi-strip">
      {cells.map((c) => (
        <div className="cell" key={c.k}>
          <div className="v num" style={{ color: c.color }} data-console-kpi={c.k}>
            {c.v}
          </div>
          <div className="k">{c.k}</div>
        </div>
      ))}
    </div>
  );
}

function GpuList({ s, onMenu, focusGpuIndex, actionable }: { s: Server; onMenu: (pid: number, x: number, y: number) => void; focusGpuIndex?: number; actionable: boolean }) {
  const { colorOf, tempAlert } = useStoreControls();
  const { t } = useTranslation();
  const [inspect, setInspect] = useState(false);
  const [matrix, setMatrix] = useState(() => {
    const saved = readPreference('sc.gpu.matrix');
    return saved === 'true' || (saved !== 'false' && s.gpus.length >= 4);
  });

  const toggleMatrix = () => {
    setMatrix(!matrix);
    savePreference('sc.gpu.matrix', String(!matrix));
  };

  return (
    <>
      <div className="gpu-section-heading">
        <p className="gpu-model-heading">{[...new Set(s.gpus.map((g) => g.name))].join(' / ')}</p>
        {api && <button className="btn mini" onClick={() => setInspect(true)} aria-haspopup="dialog">{t('research.gpuProcesses')}</button>}
        {s.gpus.length >= 4 && <button className="btn mini" onClick={toggleMatrix} title={t('workbench.gpuLayout')}>
          {t(matrix ? 'workbench.detailed' : 'workbench.compact')}
        </button>}
      </div>
      {inspect && <Suspense fallback={<p role="status">{t('research.loading')}</p>}><GpuProcessDrawer serverId={s.id} name={s.name} onClose={() => setInspect(false)} /></Suspense>}
      <div className={`gpu-list ${matrix ? 'matrix' : ''}`}>
      {s.gpus.map((g) => {
        const utilKnown = gpuMetricAvailable(g, 'util');
        const memoryKnown = gpuMetricAvailable(g, 'memTotal') && gpuMetricAvailable(g, 'memUsed') && g.memTotal > 0;
        const memPct = memoryKnown ? (g.memUsed / g.memTotal) * 100 : 0;
        return (
          <div className="gpu-card" key={g.index} data-gpu-index={g.index} data-focused={g.index === focusGpuIndex || undefined}>
            <div className="h">
              <span className="idx">GPU {g.index}</span>
              <span className="nm">{s.gpuProcessesAvailable === false ? t('shell.unavailable') : gpuOwners(s, g).join(', ') || t('workbench.noProcesses')}</span>
            </div>

            <div className="metric-line">
              <span className="num" style={{ fontSize: 'calc(var(--fs-kpi) - 6px)', color: utilKnown ? colorOf(g.util) : undefined }}>
                {utilKnown ? g.util + '%' : t('gpu.na')}
              </span>
              <span className="note">{t('gpu.util')}</span>
            </div>
            <div className="bar" style={{ marginTop: 6 }}>
              <i style={{ width: utilKnown ? g.util + '%' : '0%', background: colorOf(g.util) }} />
            </div>

            <div className="metric-line" style={{ marginTop: 10 }}>
              <span className="num" style={{ fontSize: 15, color: memoryKnown ? colorOf(memPct) : undefined }}>
                {memoryKnown ? `${(g.memUsed / 1024).toFixed(1)} / ${(g.memTotal / 1024).toFixed(0)} GiB` : t('gpu.na')}
              </span>
              <span className="note">{memoryKnown ? t('gpu.vramPct', { v: memPct.toFixed(0) }) : t('gpu.na')}</span>
            </div>
            <div className="bar" style={{ marginTop: 6 }}>
              <i style={{ width: `${memPct}%`, background: colorOf(memPct) }} />
            </div>

            <div className="gpu-free"><strong className="num">{Number.isFinite(freeGiB(g)) ? freeGiB(g).toFixed(1) + ' GiB' : t('gpu.na')}</strong><span>{t('workbench.freeMemory')}</span></div>
            <div className="metrics">
              <div>
                {t('gpu.temp')}<b style={g.temp != null && g.temp >= tempAlert ? { color: 'var(--crit)' } : undefined}>{g.temp == null ? t('gpu.na') : `${g.temp}°C`}</b>
              </div>
              <div>
                {t('gpu.power')}<b>{g.power == null ? t('gpu.na') : `${g.power} W`}</b>
              </div>
              <div title={g.fan == null ? t('gpu.fanNaTip') : undefined}>
                {t('gpu.fan')}<b>{g.fan == null ? t('gpu.na') : `${g.fan}%`}</b>
              </div>
            </div>

            <div className="gpu-procs">
              {g.procs.length === 0 && <span className="faint">{s.gpuProcessesAvailable === false ? t('features.gpuProcessesUnavailable') : t('workbench.noProcesses')}</span>}
              {g.procs.map((p) => (
                <div
                  key={p.pid}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (actionable) onMenu(p.pid, e.clientX, e.clientY);
                  }}
                  className="gpu-proc-line"
                >
                  <span className="mono" style={{ color: 'var(--text)' }}>
                    {p.pid}
                  </span>
                  <span title={p.name}>{p.user || s.processes.find((item) => item.pid === p.pid)?.user || p.name}</span>
                  <span className="mono" style={{ marginLeft: 'auto' }}>
                    {Number.isFinite(p.memMb) ? (p.memMb / 1024).toFixed(1) + ' GiB' : t('gpu.na')}
                  </span><button className="btn mini proc-action" disabled={!actionable} aria-label={t('ctx.proc', { pid: p.pid })} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onMenu(p.pid, r.left, r.bottom); }}>⋯</button>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      </div>
    </>
  );
}

function ProcessTable({ s, onMenu, actionable }: { s: Server; onMenu: (pid: number, x: number, y: number) => void; actionable: boolean }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [user, setUser] = useState('all');
  const [onlyGpu, setOnlyGpu] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('cpu');
  const [asc, setAsc] = useState(false);

  const users = useMemo(() => Array.from(new Set(s.processes.map((p) => p.user))).sort(), [s.processes]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = s.processes.filter((p) => {
      if (user !== 'all' && p.user !== user) return false;
      if (onlyGpu && s.gpuProcessesAvailable !== false && p.gpu === null) return false;
      if (!q) return true;
      return p.command.toLowerCase().includes(q) || String(p.pid).includes(q) || p.user.includes(q);
    });
    list = [...list].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const r = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return asc ? r : -r;
    });
    return list;
  }, [s.processes, s.gpuProcessesAvailable, query, user, onlyGpu, sortKey, asc]);

  const th = (key: SortKey, label: string, w?: number) => (
    <th
      style={{ width: w }}
      onClick={() => {
        if (key === sortKey) setAsc(!asc);
        else {
          setSortKey(key);
          setAsc(false);
        }
      }}
    >
      <button className="table-sort">{label}{sortKey === key ? (asc ? ' ▲' : ' ▼') : ''}</button>
    </th>
  );

  return (
    <>
      <div className="toolbar">
        <input
          className="mini"
          placeholder={t('proc.searchPh')} aria-label={t('proc.searchPh')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className="mini" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="all">{t('proc.allUsers')}</option>
          {users.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
        <label className="dim" style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <input type="checkbox" checked={onlyGpu && s.gpuProcessesAvailable !== false} disabled={s.gpuProcessesAvailable === false} onChange={(e) => setOnlyGpu(e.target.checked)} />
          {t('proc.onlyGpu')}
        </label>
        <span className="faint">
          {t('proc.count', { a: rows.length, b: s.processes.length })}
        </span>
      </div>

      <div className="table-wrap">
        <table className="proc">
          <thead>
            <tr>
              {th('pid', t('proc.pid'), 80)}
              {th('user', t('proc.user'), 90)}
              {th('cpu', t('proc.cpu'), 80)}
              {th('mem', t('proc.mem'), 80)}
              {th('rssMb', t('proc.rss'), 90)}
              {th('state', t('proc.stat'), 60)}
              <th style={{ width: 60 }}>GPU</th>
              <th>{t('proc.command')}</th><th aria-label={t('workbench.actions')} />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 300).map((p: ProcessItem) => (
              <tr
                key={p.pid}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (actionable) onMenu(p.pid, e.clientX, e.clientY);
                }}
              >
                <td className="mono">{p.pid}</td>
                <td>{p.user}</td>
                <td className="num">{p.cpu.toFixed(1)}</td>
                <td className="num">{p.mem.toFixed(1)}</td>
                <td className="num">{(p.rssMb / 1024).toFixed(1)}G</td>
                <td className="mono" style={{ color: p.state === 'Z' ? 'var(--crit)' : undefined }}>
                  {p.state}
                </td>
                <td className="mono">{(p.gpuIndices || (p.gpu == null ? [] : [p.gpu])).join(', ')}</td>
                <td className="mono" title={p.command}>
                  {p.command}
                </td><td><button className="btn mini proc-action" disabled={!actionable} aria-label={t('ctx.proc', { pid: p.pid })} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onMenu(p.pid, r.left, r.bottom); }}>⋯</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export const ServerPanel = memo(function ServerPanel({
  s: base,
  onBack,
  tab,
  onTab,
  sampleNow,
  focusGpuIndex,
}: {
  s: Server;
  onBack: () => void;
  tab: 'gpu' | 'proc' | 'files' | 'term' | 'history';
  onTab: (t: 'gpu' | 'proc' | 'files' | 'term' | 'history') => void;
  sampleNow: number;
  focusGpuIndex?: number;
}) {
  const live = useLiveServer(base)!;
  const { kill, restartService, demo, refreshMs, pushToast } = useStoreControls();
  const { t } = useTranslation();
  const { server: s, system, processes: processFresh, gpu: gpuFresh } = useMemo(
    () => displaySample(live, demo, refreshMs, sampleNow), [live, demo, refreshMs, sampleNow]);
  const collector = s.monitoring?.mode === 'headless';
  const actionable = processFresh && !collector;
  const delayed = [!gpuFresh && 'GPU', !system && t('kpi.mem'), !processFresh && t('kpi.processes')].filter(Boolean);
  const hasSample = demo || !!s.collectedAt;
  useEffect(() => {
    if (tab === 'gpu' && hasSample && focusGpuIndex != null) document.querySelector(`[data-gpu-index="${focusGpuIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [s.id, tab, hasSample, focusGpuIndex]);
  const [menu, setMenu] = useState<{ pid: number; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<{ pid: number; signal: 'TERM' | 'KILL' } | null>(null);
  const [identity, setIdentity] = useState(''), [identityError, setIdentityError] = useState('');
  const confirmPid = confirm?.pid;
  useEffect(() => {
    let disposed = false; setIdentity(''); setIdentityError('');
    if (confirmPid == null) return;
    if (demo) { setIdentity('demo'); return; }
    void api?.workbenchRequest<{ startTicks?: string }>({ operation: 'process', serverId: s.id, pid: confirmPid }).then((result) => {
      if (disposed) return; if (!result.ok || !result.data?.startTicks || !/^\d+$/.test(String(result.data.startTicks))) throw new Error(result.error || 'Process identity unavailable'); setIdentity(String(result.data.startTicks));
    }).catch((error) => { if (!disposed) setIdentityError(String(error)); });
    return () => { disposed = true; };
  }, [confirmPid, s.id, demo]);
  const [restartAsk, setRestartAsk] = useState(false);
  const [svcName, setSvcName] = useState('docker');
  const [snippets, setSnippets] = useState<Array<{ id: string; name: string; cmd: string }>>([]);
  const [snipOut, setSnipOut] = useState<{ name: string; output: string; error?: string } | null>(null);
  const [snippetBusy, setSnippetBusy] = useState(false);
  const commandGeneration = useRef(0);
  useLayoutEffect(() => { commandGeneration.current += 1; setMenu(null); setConfirm(null); setRestartAsk(false); setSnipOut(null); setSnippetBusy(false); }, [s.id]);
  useEffect(() => {
    if (!actionable) { setMenu(null); setConfirm(null); setRestartAsk(false); }
  }, [actionable]);

  useEffect(() => {
    if (!api) return;
    let live = true, updated = false;
    const off = api.onSnippetsChanged((items) => {
      updated = true;
      if (live) setSnippets(items);
    });
    void api.snippetsList().then((items) => {
      if (live && !updated) setSnippets(items);
    }).catch((error) => {
      if (live && !updated) pushToast({ level: 'error', title: t('settings.snippets'), detail: String(error) });
    });
    return () => { live = false; off?.(); };
  }, [pushToast, t]);

  const runSnippet = async (sn: { id: string; name: string; cmd: string }) => {
    if (!api || snippetBusy) return;
    setSnippetBusy(true);
    setSnipOut({ name: sn.name, output: t('server.running') });
    const generation = ++commandGeneration.current;
    try {
      const r = await api.exec(s.id, sn.cmd);
      if (generation !== commandGeneration.current) return;
      const stdout = r.data?.stdout || '';
      const stderr = r.data?.stderr || '';
      const output = stdout + (stdout && stderr && !stdout.endsWith('\n') ? '\n' : '') + stderr;
      const error = r.ok && r.data ? undefined : r.error || t('server.execFail');
      // Closing the dialog dismisses presentation, not the in-flight command.
      setSnipOut(prev => prev && { name: sn.name, output: output || (error ? '' : t('server.noOutput')), error });
    } catch (error) {
      if (generation === commandGeneration.current) setSnipOut(prev => prev && { name: sn.name, output: '', error: String(error) });
    } finally {
      if (generation === commandGeneration.current) setSnippetBusy(false);
    }
  };

  const confirmRef = useRef<HTMLDivElement>(null);
  const restartRef = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  useDialogFocus(!!confirm, confirmRef, () => setConfirm(null));
  useDialogFocus(restartAsk, restartRef, () => setRestartAsk(false));
  useDialogFocus(!!snipOut, outputRef, () => setSnipOut(null));
  const target = confirm ? s.processes.find((p) => p.pid === confirm.pid) : undefined;

  const doRestart = () => {
    const name = svcName.trim();
    if (!name) return;
    restartService(s.id, name);
    setRestartAsk(false);
  };

  return (
    <>
      <div className="server-identity">
        <button className="btn" onClick={onBack}>
          ← {t('nav.overview')}
        </button>
        <span style={{ fontWeight: 600, fontSize: 'calc(var(--fs) + 2px)' }}>{s.name}</span>
        <span className="mono faint">
          {s.host}
        </span>
        {collector && <span className="badge">{t(s.monitoring?.sourceError ? 'sources.unavailable' : 'sources.headless')}</span>}
        <span style={{ flex: 1 }} />
        {snippets.length > 0 && (
          <select
            className="mini"
            value=""
            title={t('server.quickCommands')}
            aria-label={t('server.quickCommands')}
            disabled={snippetBusy}
            onChange={(e) => {
              const sn = snippets.find((x) => x.id === e.target.value);
              if (sn) runSnippet(sn);
              e.target.value = '';
            }}
          >
            <option value="">{t('server.quickCommands')}</option>
            {snippets.map((sn) => (
              <option key={sn.id} value={sn.id}>
                {sn.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {s.status !== 'online' && (
        <div className="empty">
          {t('server.offline', {status: t(s.status === 'timeout' ? 'server.timeout' : 'server.offlineWord')})}
        </div>
      )}
        <>
          {s.status === 'online' && delayed.length > 0 && (tab === 'gpu' || tab === 'proc') && <div className="inline-status" role="status">{s.collectedAt ? t('workbench.stale') + ' · ' + delayed.join(' / ') : t('workbench.waiting')}</div>}
          {hasSample && (tab === 'gpu' || tab === 'proc') && <KpiStrip s={s} system={system} processes={processFresh} />}
          <div className="tabs">
            <button className={tab === 'gpu' ? 'on' : ''} onClick={() => onTab('gpu')}>
              {t('server.gpuTab', { n: s.gpus.length })}
            </button>
            <button className={tab === 'proc' ? 'on' : ''} onClick={() => onTab('proc')}>
              {t('server.procTab', { n: processFresh ? s.processes.length : '—' })}
            </button>
            <button className={tab === 'files' ? 'on' : ''} onClick={() => onTab('files')}>
              {t('server.filesTab')}
            </button>
            <button className={tab === 'term' ? 'on' : ''} onClick={() => onTab('term')}>
              {t('server.termTab')}
            </button>
            <button className={tab === 'history' ? 'on' : ''} onClick={() => onTab('history')}>
              {t('monitor.title')}
            </button>
            {(tab === 'files' || tab === 'gpu' || tab === 'proc') && <span className="note">
              {t(tab === 'files' ? 'server.filesHint' : 'workbench.processHint')}
            </span>}
          </div>
          {tab === 'gpu' && hasSample && <GpuList s={s} actionable={actionable} focusGpuIndex={focusGpuIndex} onMenu={(pid, x, y) => setMenu({ pid, x, y })} />}
          {tab === 'proc' && collector && <p className="dim">{t('sources.readonly')}</p>}
          {tab === 'proc' && hasSample && processFresh && <ProcessTable s={s} actionable={actionable} onMenu={(pid, x, y) => setMenu({ pid, x, y })} />}
          {tab === 'history' && <HistoryPanel s={s} />}
        </>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <div className="hdr">{t('ctx.proc', { pid: menu.pid })}</div>
          <button
            onClick={() => {
              setConfirm({ pid: menu.pid, signal: 'TERM' });
              setMenu(null);
            }}
          >
            {t('ctx.termSig')}
          </button>
          <button
            className="danger"
            onClick={() => {
              setConfirm({ pid: menu.pid, signal: 'KILL' });
              setMenu(null);
            }}
          >
            {t('ctx.forceKill')}
          </button>
          <button onClick={() => { window.dispatchEvent(new CustomEvent('sc:workbench', { detail: { serverId: s.id, pid: menu.pid } })); setMenu(null); }}>{t('features.processDetails', { defaultValue: 'Process details' })}</button>
          <div className="sep" />
          <button
            onClick={() => {
              navigator.clipboard?.writeText(String(menu.pid));
              setMenu(null);
            }}
          >
            {t('ctx.copyPid')}
          </button>
          <button
            onClick={() => {
              const cmd = s.processes.find((p) => p.pid === menu.pid)?.command ?? '';
              navigator.clipboard?.writeText(cmd);
              setMenu(null);
            }}
          >
            {t('ctx.copyCmd')}
          </button>
          <div className="sep" />
          <button
            onClick={() => {
              setSvcName('docker');
              setRestartAsk(true);
              setMenu(null);
            }}
          >
            {t('ctx.restartSvc')}
          </button>
        </ContextMenu>
      )}

      {confirm && (
        <div className="mask" onClick={() => setConfirm(null)}>
          <div className="dialog" ref={confirmRef} role="dialog" aria-modal="true" aria-label={t('ctx.proc', {pid: confirm?.pid})} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ color: 'var(--crit)' }}>
              {t('ctx.confirmKillTitle', { force: confirm.signal === 'KILL' ? t('ctx.forceWord') : '', pid: confirm.pid })}
            </h3>
            <div className="body">
              {t('ctx.targetMachine')} <code>{s.name}</code>（{s.host}）
              <br />
              {t('ctx.cmdline')} <code>{target?.command ?? ''}</code>
              <br />
              {t('ctx.willExec')} <code>kill -{confirm.signal === 'KILL' ? '9' : '15'} {confirm.pid}</code>
              <br />
              <span style={{ color: 'var(--warn)' }}>{t('ctx.irreversible')}</span>
            </div>
            {!identity && <p className="note" role="status">{identityError || t('features.verifyingProcess', { defaultValue: 'Verifying process identity…' })}</p>}
            <div className="foot">
              <button className="btn" onClick={() => setConfirm(null)}>
                {t('ctx.cancel')}
              </button>
              <button
                className="btn danger"
                disabled={!identity || !actionable}
                onClick={() => {
                  if (!identity) return;
                  kill(s.id, confirm.pid, confirm.signal, demo ? undefined : identity);
                  setConfirm(null);
                }}
              >
                {t('ctx.confirmExec')}
              </button>
            </div>
          </div>
        </div>
      )}

      {restartAsk && (
        <div className="mask" onClick={() => setRestartAsk(false)}>
          <div className="dialog" ref={restartRef} role="dialog" aria-modal="true" aria-label={t('restart.title')} tabIndex={-1} style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3>{t('restart.title')}</h3>
            <div className="field">
              <label>{t('restart.svcName')}</label>
              <input
                className="mini"
                style={{ width: '100%' }}
                autoFocus
                value={svcName}
                onChange={(e) => setSvcName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && doRestart()}
              />
            </div>
            <div className="body dim">
              {t('restart.willExecOn', { name: s.name })} <code>systemctl restart {svcName.trim() || '…'}</code>
            </div>
            <div className="foot">
              <button className="btn" onClick={() => setRestartAsk(false)}>
                {t('ctx.cancel')}
              </button>
              <button className="btn primary" disabled={!svcName.trim()} onClick={doRestart}>
                {t('restart.confirmRestart')}
              </button>
            </div>
          </div>
        </div>
      )}

      {snipOut && (
        <div className="mask" onClick={() => setSnipOut(null)}>
          <div className="dialog" ref={outputRef} role="dialog" aria-modal="true" aria-label={t('server.quickCommands')} tabIndex={-1} style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <h3>{t('server.quickTitle', {name: snipOut.name})}</h3>
            <div className="body">
              {snipOut.error && <p className="pc-error" role="alert">{snipOut.error}</p>}
              <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 360, overflow: 'auto', fontSize: 12 }}>
                {snipOut.output}
              </pre>
            </div>
            <div className="foot">
              <button className="btn" disabled={snippetBusy || !snipOut.output} onClick={() => navigator.clipboard?.writeText(snipOut.output)}>
                {t('server.copyOutput')}
              </button>
              <button className="btn primary" onClick={() => setSnipOut(null)}>
                {t('settings.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
