import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Cpu, RefreshCw } from 'lucide-react';
import { Drawer } from './Drawer';
import { request } from '../research/request';

type Row = { index: number; pid: number; user?: string; name?: string; memMb: number | null; sm: number | null;
  bandwidth: number | null; runId?: string; run?: string };
type Inspection = { at: number; pmon: boolean; apps: boolean; rows: Row[] };

export default function GpuProcessDrawer({ serverId, name, onClose }: { serverId: string; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState<Inspection>(), [error, setError] = useState(''), [revision, reload] = useState(0);
  const [busy, setBusy] = useState(true), [query, setQuery] = useState(''), [limit, setLimit] = useState(100);
  useEffect(() => {
    let mounted = true;
    setBusy(true); setError(''); setValue(undefined);
    void request<Inspection>('gpuProcesses', { serverId }).then((data) => {
      if (mounted) setValue(data);
    }).catch((e) => { if (mounted) setError(String(e)); }).finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; };
  }, [revision, serverId]);
  const rows = useMemo(() => value?.rows.filter((row) => [row.index, row.user, row.name, row.pid, row.run, row.runId].join(' ').toLowerCase().includes(query.trim().toLowerCase())) ?? [], [value, query]);
  const open = (runId: string) => {
    onClose();
    window.dispatchEvent(new CustomEvent('sc:workbench', { detail: { serverId, runId } }));
  };
  const percent = (value: number | null) => value == null ? '—' : value + '%';
  return createPortal(<Drawer id="gpuProcesses" icon={Cpu} title={t('research.gpuProcesses')} onClose={onClose}>
    <section className="sheet-body gpu-ownership" aria-busy={busy}>
      <div className="ownership-tools">
        <strong>{name}</strong>
        <input className="mini" type="search" aria-label={t('proc.searchPh')} placeholder={t('proc.searchPh')} value={query}
          onChange={(e) => { setQuery(e.target.value); setLimit(100); }} />
        <button className="btn" disabled={busy} onClick={() => reload(revision + 1)}><RefreshCw size={14} />{t('research.refresh')}</button>
      </div>
      {busy && <p role="status">{t('research.loading')}</p>}
      {error && <p className="monitor-error" role="alert">{error}</p>}
      {value && <>
        <p className="note">{t('workbench.updated', { time: new Date(value.at).toLocaleTimeString() })} · {t('proc.count', { a: rows.length, b: value.rows.length })}</p>
        {!value.pmon && <p className="note">nvidia-smi pmon · {t('shell.unavailable')}</p>}
        {!value.apps && <p className="note">{t('features.gpuProcessesUnavailable')}</p>}
        {!rows.length && value.apps && !query && <p className="note">{t('shell.noOwners')}</p>}
        {rows.slice(0, limit).map((row) => <article className="card ownership-row" key={row.index + '-' + row.pid}>
          <div><strong>GPU {row.index}</strong><span className="mono">PID {row.pid}</span></div>
          <div><strong>{row.user || '—'}</strong><span>{row.name || '—'}</span></div>
          <div><strong>{row.memMb == null ? '—' : row.memMb + ' MiB'}</strong><span>SM {percent(row.sm)} · MEM {percent(row.bandwidth)}</span></div>
          {row.runId && <button className="btn" title={row.runId} onClick={() => open(row.runId!)}>{row.run || row.runId}</button>}
        </article>)}
        {rows.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>{t('research.more')}</button>}
        <p className="note">{t('research.pmonNote')}</p>
      </>}
    </section>
  </Drawer>, document.body);
}
