import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import uPlot from 'uplot';
import { api } from '../api';
import type { Run, MetricSeries } from '../research/schema';
import { alignRuns, type ComparedRun } from '../research/comparison';
import { csvCell, downloadText, seriesDashes } from '../telemetry/history-view';
import { useChartStyle } from '../research/chart-style';
import 'uplot/dist/uPlot.min.css';

export default function RunComparison({ runs, onClose }: { runs: Run[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [metric, setMetric] = useState('loss'), [axis, setAxis] = useState<'step' | 'elapsed'>('step');
  const [error, setError] = useState(''), [loaded, setLoaded] = useState<{ key: string; values: ComparedRun[] } | null>(null);
  const [retry, setRetry] = useState(0);
  const current = useRef(runs);
  current.current = runs;
  const key = JSON.stringify([runs.map(({ id, serverId }) => [serverId, id]), metric, axis]);
  const values = loaded?.key === key ? loaded.values : [];
  const names = [...new Set(['loss', ...runs.flatMap((run) => (run.summary || []).map((point) => point.name))])];
  useEffect(() => {
    let disposed = false; setError('');
    const load = () => Promise.all(current.current.slice(0, 8).map(async (run) => {
      if (!api) throw new Error('Desktop API unavailable');
      const result = await api.workbenchRequest<MetricSeries>({ operation: 'runMetrics', runId: run.id, serverId: run.serverId, name: metric, axis: axis === 'step' ? 'step' : 'time', limit: 4000 });
      if (!result.ok || !result.data) throw new Error(result.error || 'Metric query failed');
      return { run, series: result.data };
    })).then((result) => {
      if (disposed) return;
      setLoaded({ key, values: result });
      if (current.current.some((run) => ['starting', 'running', 'unknown'].includes(run.status))) timer = setTimeout(load, 5000);
    }).catch((e) => { if (!disposed) setError(String(e)); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [metric, axis, key, retry]);
  return <section className="card research-comparison" aria-label={t('research.compare')}>
    <div className="workcenter-heading"><h2>{t('research.compare')}</h2><button className="btn" onClick={onClose}>{t('research.closeComparison')}</button></div>
    <p className="note">{t('research.compareNote')}</p>
    <div className="research-filters"><select aria-label={t('research.compareMetric')} value={metric} onChange={(e) => setMetric(e.target.value)}>{names.map((name) => <option key={name}>{name}</option>)}</select><select aria-label={t('research.compareAxis')} value={axis} onChange={(e) => setAxis(e.target.value === 'step' ? 'step' : 'elapsed')}><option value="step">step</option><option value="elapsed">{t('research.elapsed')}</option></select><button className="btn" disabled={!values.length} onClick={() => { const rows: unknown[][] = [['run_id', 'run', 'timestamp_utc', 'step', metric, 'min', 'max', 'missing_count'], ...values.flatMap(({ run, series }) => series.points.map((point) => [run.id, run.name, new Date(point.at).toISOString(), point.step, point.value, point.min, point.max, point.missing || (point.value === null ? 1 : 0)]))]; downloadText('run-comparison-' + metric + '.csv', '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n'), 'text/csv'); }}>CSV</button></div>
    {error && <div role="alert" className="monitor-error">{error} <button className="btn" onClick={() => setRetry((value) => value + 1)}>{t('transfer.retryBtn')}</button></div>}
    {values.length ? <ComparisonChart values={values} axis={axis} metric={metric} /> : !error && <p role="status">{t('research.loading')}</p>}
    <div className="research-table"><table><thead><tr><th>{t('research.name')}</th><th>{t('research.status')}</th><th>{metric}</th><th>{t('research.parameters')}</th></tr></thead><tbody>{runs.map((run) => <tr key={run.id}><th>{run.name}</th><td>{t('research.statuses.' + run.status)}</td><td>{run.summary?.find((point) => point.name === metric)?.value ?? '—'}</td><td><code>{JSON.stringify(run.parameters)}</code></td></tr>)}</tbody></table></div>
  </section>;
}
function ComparisonChart({ values, axis, metric }: { values: ComparedRun[]; axis: 'step' | 'elapsed'; metric: string }) {
  const host = useRef<HTMLDivElement>(null);
  const style = useChartStyle();
  const data = useMemo(() => alignRuns(values, axis) as uPlot.AlignedData, [values, axis]);
  useEffect(() => {
    if (!host.current || !data[0].length) return;
    const element = host.current;
    const chart = new uPlot({ width: Math.max(160, element.clientWidth), height: 300, scales: { x: { time: false } }, series: [{ label: axis }, ...values.slice(0, 8).map(({ run }, index) => ({ label: run.name + ' · ' + run.id.slice(0, 8), stroke: index % 2 ? style.muted : style.ink, dash: seriesDashes[index], width: 2, spanGaps: false }))], axes: style.axes }, data, element);
    element.querySelectorAll<HTMLElement>('.u-marker').forEach((marker, index) => {
      if (!seriesDashes[index]?.length) return;
      marker.style.borderStyle = index === 2 || index === 6 ? 'dotted' : 'dashed';
    });
    const observer = new ResizeObserver(() => { if (element.clientWidth) chart.setSize({ width: element.clientWidth, height: 300 }); }); observer.observe(element);
    return () => { observer.disconnect(); chart.destroy(); };
  }, [values, axis, metric, data, style]);
  return <div ref={host} className="training-chart" role="img" aria-label={metric} />;
}
