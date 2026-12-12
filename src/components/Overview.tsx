import { lazy, Suspense, useState } from 'react';
import { Activity, Cpu, FolderOpen, History, Search, Terminal, MemoryStick, ListFilter, Server as ServerIcon } from 'lucide-react';
import { useStore } from '../state';
import { useTranslation } from 'react-i18next';
import type { Server } from '../types';
import { freeGiB, gpuOwners, matchingGpus, displaySample, gpuInterval, isFreshGpu, gpuMetricAvailable } from '../resources';
import { readPreference, savePreference } from '../telemetry/preferences';
import { GpuGauge } from './GpuGauge';
import { Sparkline } from './Sparkline';
import { queueTerminalCommand, queueFilesPath } from '../workbench-navigation';

const ResearchPane = lazy(() => import('./ResearchPane'));

type OpenServer = (id: string, tab?: 'gpu' | 'files' | 'term', gpuIndex?: number) => void;

export function Overview({ onOpen, onHistory }: { onOpen: OpenServer; onHistory: (s: Server) => void }) {
  const { servers, demo, refreshMs, sampleNow } = useStore();
  const { t } = useTranslation();
  const [homeView, setHomeView] = useState<'resources' | 'experiments'>(() => readPreference('sc.homeView') === 'experiments' ? 'experiments' : 'resources');
  const [query, setQuery] = useState('');
  const [minimum, setMinimum] = useState('');
  const [model, setModel] = useState('');
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [sort, setSort] = useState('free');
  const min = Math.max(0, Number(minimum) || 0);
  const models = [...new Set(servers.flatMap((s) => s.gpus.map((g) => g.name)))].sort();
  const q = query.trim().toLowerCase();
  const cards = servers.map((base) => {
    const { server, gpu: fresh } = displaySample(base, demo, refreshMs, sampleNow);
    const interval = gpuInterval(server, refreshMs);
    const current = fresh ? server.gpus.filter((g) => demo || isFreshGpu(g, interval, sampleNow)) : [];
    const matches = matchingGpus(server, min, model, q, sampleNow, refreshMs, demo);
    const free = matches.map(freeGiB);
    return { server, matches, current, fresh, maxFree: free.length ? Math.max(...free) : -1 };
  });
  const allOnline = cards.filter(({ fresh }) => fresh);
  const gpuCount = allOnline.reduce((sum, card) => sum + card.current.length, 0);
  const candidates = allOnline.flatMap(({ matches }) => matches);
  const rows = cards.filter(({ server, current, matches }) => {
    if (onlineOnly && server.status !== 'online') return false;
    if (min > 0 || model) return matches.length > 0;
    if (!q) return true;
    const owners = server.gpuProcessesAvailable ? current.flatMap((g) => gpuOwners(server, g)) : [];
    return [server.name, server.host, server.group, ...server.gpus.map((g) => g.name), ...owners].join(' ').toLowerCase().includes(q);
  });
  rows.sort((a, b) => sort === 'name' ? a.server.name.localeCompare(b.server.name) : b.maxFree - a.maxFree);
  const reset = () => { setQuery(''); setMinimum(''); setModel(''); setOnlineOnly(false); };
  const metrics = [
    { icon: Activity, value: `${allOnline.length}/${servers.length}`, label: t('workbench.servers') },
    { icon: Cpu, value: String(gpuCount), label: t('workbench.gpus') },
    { icon: ListFilter, value: String(candidates.length), label: t('workbench.matches') },
    { icon: MemoryStick, value: candidates.length ? `${Math.max(...candidates.map(freeGiB)).toFixed(1)} GiB` : '—', label: t('workbench.largest') },
  ];

  return <>
    <div className="workbench-heading">
      <h1>{t(homeView === 'resources' ? 'shell.overview' : 'research.views.experiments')}</h1>
    <div className="home-view-switch">{(['resources', 'experiments'] as const).map((view) => <button className={'btn ' + (homeView === view ? 'on' : '')} aria-pressed={homeView === view} key={view} onClick={() => { setHomeView(view); savePreference('sc.homeView', view); }}>{t('research.views.' + view)}</button>)}</div>
    </div>
    {homeView === 'experiments' ? <Suspense fallback={<p>{t('research.loading')}</p>}><ResearchPane servers={servers} onTerminal={(id, command) => { if (command) queueTerminalCommand(id, command); onOpen(id, 'term'); }} onFiles={(id, directory) => { if (directory) queueFilesPath(id, directory); onOpen(id, 'files'); }} /></Suspense> : <>
    <div className="fleet-summary">{metrics.map(({ icon: Icon, value, label }) => <div className="summary-cell" key={label}><Icon size={17} /><div><strong className="num">{value}</strong><span>{label}</span></div></div>)}</div>
    <div className="resource-toolbar">
      <label className="resource-search"><Search size={15} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('workbench.search')} aria-label={t('workbench.search')} /></label>
      <label>{t('workbench.minFree')}<input type="number" min="0" max="10000" className="mini" value={minimum} onChange={(e) => setMinimum(e.target.value)} placeholder="0" /> <span className="faint">GiB</span></label>
      <select className="mini" value={model} onChange={(e) => setModel(e.target.value)} aria-label={t('workbench.model')}><option value="">{t('workbench.allModels')}</option>{models.map((m) => <option key={m}>{m}</option>)}</select>
      <select className="mini" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t('workbench.sort')}><option value="free">{t('workbench.sortFree')}</option><option value="name">{t('workbench.sortName')}</option></select>
      <label><input type="checkbox" checked={onlineOnly} onChange={(e) => setOnlineOnly(e.target.checked)} />{t('workbench.onlineOnly')}</label>
    </div>
    <div className="grid resource-grid">
      {rows.map((card) => <LiveServerCard key={card.server.id} card={card} onOpen={onOpen} onHistory={onHistory} />)}
    </div>
    {!rows.length && <div className="empty resource-empty"><Search size={28} /><h3>{t('workbench.noMatch')}</h3><p>{t('workbench.noMatchHint')}</p><button className="btn" onClick={reset}>{t('workbench.reset')}</button></div>}
    <p className="resource-note">{t('workbench.permissionNote')}</p>
    </>}
  </>;
}

type ResourceCard = {
  server: Server;
  current: Server['gpus'];
  matches: Server['gpus'];
  fresh: boolean;
  maxFree: number;
};

function LiveServerCard({ card, onOpen, onHistory }: { card: ResourceCard; onOpen: OpenServer; onHistory: (s: Server) => void }) {
  const { server: s, matches, current, fresh, maxFree } = card;
  const { demo, colorOf, tempAlert } = useStore();
  const { t } = useTranslation();
  const online = s.status === 'online';
  const known = current.filter((g) => gpuMetricAvailable(g, 'util'));
  const avg = known.length ? known.reduce((sum, g) => sum + g.util, 0) / known.length : null;
  const name = [...new Set(s.gpus.map((g) => g.name.replace(/^NVIDIA /, '')))].join(' / ');
  const health = s.monitoring?.laneHealth as Record<string, { healthy?: boolean }> | undefined;
  const collector = s.monitoring?.mode === 'headless';
  const degraded = Object.values(health || {}).some((lane) => lane.healthy === false) || s.gpus.length > 0 && s.gpuProcessesAvailable === false;
  return <article className={`card resource-card ${online ? '' : 'unreachable'}`}>
    <div className="card-head">
      <span className="server-glyph"><ServerIcon size={19} strokeWidth={1.6} /><i className={`dot ${s.status}`} /></span>
      <div className="server-heading">
        <button className="server-name" onClick={() => onOpen(s.id)}>{s.name}</button>
        <div className="server-meta"><span className="resource-host">{s.host}</span><span className="resource-model" title={name}>{name || t('workbench.noGpu')}</span></div>
      </div>
      <span className="badge">{collector && s.monitoring?.sourceError ? t('sources.unavailable') : online ? `${s.gpus.length} GPU` : t('overview.offline')}</span>
    </div>
    {collector && !!s.monitoring?.storageError && <div role="status" className="monitor-error">{t('sources.storageError')}</div>}
    {online && degraded && <div role="status" className="monitor-error">{t('features.partialMetrics')}</div>}
    <div className="resource-kpis"><div><strong className="num">{maxFree >= 0 ? maxFree.toFixed(1) : '—'}<small> GiB</small></strong><span>{t('workbench.largest')}</span></div><div><strong className="num" style={{ color: online && avg != null ? colorOf(avg) : undefined }}>{online && fresh && avg != null ? Math.round(avg) + '%' : '—'}</strong><span>{t('overview.avgUtil')}</span></div><div><strong className="num">{matches.length}</strong><span>{t('workbench.matches')}</span></div></div>
    <Sparkline values={s.history} color={online ? 'var(--text-dim)' : 'var(--text-faint)'} />
    <div className="resource-gpus">{s.gpus.map((g) => <GpuGauge key={g.uuid || g.index} id={s.id + ':' + (g.uuid || g.index)} gpu={g} online={online} fresh={current.includes(g)} tempAlert={tempAlert} color={colorOf(g.util)} owners={gpuOwners(s, g)} isMatch={matches.includes(g)} freeGiBVal={freeGiB(g)} onClick={() => onOpen(s.id, 'gpu', g.index)} />)}</div>
    <div className="resource-footer"><span>{collector && t('sources.headless') + ' · '}{demo ? t('workbench.demo') : s.collectedAt ? t('workbench.updated', { time: new Date(s.laneTimestamps?.gpu ?? s.collectedAt).toLocaleTimeString() }) : t('workbench.waiting')}{online && !fresh && !demo && ` · ${t('workbench.stale')}`}{s.monitoring?.effectiveIntervalMs != null && ` · ${s.monitoring.effectiveIntervalMs}ms`}</span><button className="btn mini" onClick={() => onHistory(s)} aria-label={t('history.title', { name: s.name })}><History size={13} />{t('monitor.title')}</button></div>
    <div className="resource-actions"><button className="btn primary" onClick={() => onOpen(s.id, 'gpu')}><Activity size={14} />{t('workbench.inspect')}</button><button className="btn" onClick={() => onOpen(s.id, 'term')}><Terminal size={14} />{t('workbench.terminal')}</button><button className="btn" onClick={() => onOpen(s.id, 'files')}><FolderOpen size={14} />{t('nav.files')}</button></div>
  </article>;
}
