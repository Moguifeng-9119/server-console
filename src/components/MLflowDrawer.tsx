import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Database } from 'lucide-react';
import type { Server } from '../types';
import type { MetricSeries } from '../research/schema';
import { request } from '../research/request';
import { Drawer } from './Drawer';
import TrainingChart from './TrainingChart';

type Experiment = { id: string; name: string };
type ExternalRun = Experiment & { startedAt: number | null; status: string; metrics: Record<string, number | null>; parameters: Record<string, string> };
type Page<T> = { items: T[]; next: string };
type Point = MetricSeries['points'][number];

export default function MLflowDrawer({ servers, defaultServerId, onClose }: {
  servers: Server[]; defaultServerId: string; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [serverId, setServer] = useState(defaultServerId || servers[0]?.id || ''), [port, setPort] = useState('5000');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [experiments, setExperiments] = useState<Page<Experiment>>(), [experiment, setExperiment] = useState('');
  const [runs, setRuns] = useState<Page<ExternalRun>>(), [run, setRun] = useState<ExternalRun>();
  const [curve, setCurve] = useState<Page<Point>>(), [metric, setMetric] = useState('');
  const revision = useRef(0);
  function reset() {
    revision.current++; setBusy(false); setExperiments(undefined); setExperiment(''); setRuns(undefined);
    setRun(undefined); setCurve(undefined); setMetric(''); setError('');
  }
  async function read<T>(view: string, data: Record<string, unknown>, apply: (page: Page<T>) => void) {
    const key = ++revision.current;
    setBusy(true); setError('');
    try {
      const page = await request<Page<T>>('mlflow', { serverId, port: Number(port), view, ...data });
      if (key === revision.current) apply(page);
    } catch (cause) { if (key === revision.current) setError(String(cause)); }
    finally { if (key === revision.current) setBusy(false); }
  }
  function listExperiments(pageToken?: string) {
    if (!pageToken) reset();
    void read<Experiment>('experiments', { pageToken }, (page) => {
      setExperiments({ ...page, items: [...(pageToken ? experiments?.items || [] : []), ...page.items] });
    });
  }
  function listRuns(experimentId: string, pageToken?: string) {
    setExperiment(experimentId);
    if (!pageToken) { setRuns(undefined); setRun(undefined); setCurve(undefined); setMetric(''); }
    if (experimentId) void read<ExternalRun>('runs', { experimentId, pageToken }, (page) => {
      setRuns({ ...page, items: [...(pageToken ? runs?.items || [] : []), ...page.items] });
    });
  }
  function showCurve(value: ExternalRun, name: string, pageToken?: string) {
    setRun(value); setMetric(name); setError('');
    if (!pageToken) setCurve(undefined);
    if (name) void read<Point>('history', { runId: value.id, metric: name, pageToken }, (page) => {
      setCurve({ ...page, items: [...(pageToken ? curve?.items || [] : []), ...page.items] });
    });
  }
  const more = (fn: () => void) => <button className="btn" disabled={busy} onClick={fn}>{t('research.more')}</button>;
  return createPortal(<Drawer id="mlflow" title="MLflow" icon={Database} onClose={onClose}>
    <section className="sheet-body research-pane" aria-busy={busy}>
      <p className="note">{t('research.mlflowNote')}</p>
      <form className="research-filters" onSubmit={(e) => { e.preventDefault(); listExperiments(); }}>
        <label>{t('research.server')}<select value={serverId} onChange={(e) => { reset(); setServer(e.target.value); }}>
          {servers.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
        </select></label>
        <label>{t('serverManager.port')}<input type="number" required min={1} max={65535} value={port} onChange={(e) => { reset(); setPort(e.target.value); }} /></label>
        <button className="btn primary" disabled={busy || !servers.some((s) => s.id === serverId)}>{t('research.mlflowRead')}</button>
      </form>
      {busy && <div role="status">{t('research.loading')}</div>}
      {error && <div role="alert" className="monitor-error">{error}</div>}
      {experiments && <div className="research-filters">
        <label>{t('research.title')}<select disabled={busy} value={experiment} onChange={(e) => listRuns(e.target.value)}>
          <option value="">—</option>{experiments.items.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select></label>
        {experiments.next && more(() => listExperiments(experiments.next))}
        {experiment && <button className="btn" disabled={busy} onClick={() => listRuns(experiment)}>{t('research.refresh')}</button>}
      </div>}
      {(experiments?.items.length === 0 || runs?.items.length === 0) && <p className="note">{t('research.empty')}</p>}
      {runs && <div className="research-list mlflow-list">{runs.items.map((item) =>
        <button key={item.id} className={'card research-run' + (item.id === run?.id ? ' on' : '')} aria-pressed={item.id === run?.id}
          disabled={busy} onClick={() => showCurve(item, Object.keys(item.metrics)[0] || '')}>
          <strong>{item.name || item.id}</strong><span>{item.status}</span>
          <small>{item.startedAt ? new Date(item.startedAt).toLocaleString() : '—'} · {item.id}</small>
        </button>)}
        {runs.next && more(() => listRuns(experiment, runs.next))}
      </div>}
      {run && <div className="card research-detail">
        <h2>{run.name || run.id}</h2>
        <label>{t('research.metric')}<select value={metric} disabled={busy} onChange={(e) => showCurve(run, e.target.value)}>
          {Object.keys(run.metrics).map((key) => <option value={key} key={key}>{key} · {run.metrics[key] ?? '—'}</option>)}
        </select></label>
        {curve && curve.items.length > 0 && <TrainingChart name={metric} series={{ points: curve.items, total: curve.items.length, downsampled: false }} axis="time" />}
        {(!metric || curve?.items.length === 0) && <small>{t('shell.unavailable')}</small>}
        {curve?.next && more(() => showCurve(run, metric, curve.next))}
        <details><summary>{t('research.parameters')}</summary><pre>{JSON.stringify(run.parameters, null, 2)}</pre></details>
      </div>}
    </section>
  </Drawer>, document.body);
}
