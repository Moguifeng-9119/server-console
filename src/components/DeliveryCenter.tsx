import { useEffect, useRef, useState } from 'react';
import { Check, Clock3, Mail, RefreshCw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { request } from '../research/request';

type Outcome = 'disabled' | 'filtered' | 'pending' | 'retrying' | 'uncertain' | 'failed' | 'sending' | 'delivered' | 'cooldown';
type Attempt = { at: number; status: Outcome; error: string };
type Delivery = Attempt & {
  id: string; title: string; body: string; serverId: string; retryable: boolean; channel: 'workbench' | 'alerts' | 'remote';
  history: Attempt[]; nextAt: number | null; updated: number;
};
type Props = { servers: { id: string; name: string }[]; query: string };

export default function DeliveryCenter({ servers, query }: Props) {
  const { t, i18n } = useTranslation();
  const [records, setRecords] = useState<Delivery[] | null>(null);
  const [error, setError] = useState(''), [retryError, setRetryError] = useState('');
  const [busy, setBusy] = useState(''), [armed, setArmed] = useState(''), [revision, setRevision] = useState(0);
  const sending = useRef(false);
  const refresh = () => setRevision((previous) => previous + 1);
  useEffect(() => {
    let live = true, timer: number;
    const load = async () => {
      try {
        const next = await request<Delivery[]>('notificationList', { limit: 200 });
        if (live) { setRecords(next); setError(''); }
      } catch (e) { if (live) setError(String(e)); }
      finally { if (live) timer = window.setTimeout(load, 5000); }
    };
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [revision]);

  const retry = async (record: Delivery) => {
    if (sending.current) return;
    const confirm = record.status === 'uncertain';
    if (confirm && armed !== record.id) { setArmed(record.id); return; }
    sending.current = true; setBusy(record.id); setRetryError(''); setArmed('');
    try { await request('notificationRetry', { id: record.id, channel: record.channel, confirm }); refresh(); }
    catch (e) { setRetryError(String(e)); }
    finally { setBusy(''); sending.current = false; }
  };

  const time = (at: number) => new Date(at).toLocaleString(i18n.language);
  const host = (row: Delivery) => servers.find((server) => server.id === row.serverId)?.name || row.serverId;
  const state = (status: Outcome) => t('deliveries.' + status);
  const matches = records?.filter((row) => !query || [row.title, row.body, host(row), state(row.status), row.error].join(' ').toLocaleLowerCase().includes(query));
  return <section aria-label={t('deliveries.title')} className="delivery-list">
    <div className="delivery-row">
      <span className="dim">{t('deliveries.retention')}</span>
      <button className="sheet-icon" title={t('monitor.refresh')} aria-label={t('monitor.refresh')} onClick={refresh}><RefreshCw size={14} /></button>
    </div>
    {(error || retryError) && <p role="alert" className="delivery-error">{retryError || error}</p>}
    {!records && !error && <p role="status">{t('research.loading')}</p>}
    {matches?.length === 0 && <div className="empty" role="status"><Mail size={24} />{t(query ? 'workbench.noMatch' : 'deliveries.empty')}</div>}
    {matches?.map((record) => {
      const failed = ['failed', 'uncertain'].includes(record.status);
      const badge = record.status === 'delivered' ? <Check size={14} /> : failed ? <TriangleAlert size={14} /> : <Clock3 size={14} />;
      return <article key={record.id} className="delivery-item">
        <div className="delivery-row">
          <strong>{record.title || host(record)}</strong>
          <span className={'delivery-state' + (failed ? ' delivery-error' : '')}>{badge}{state(record.status)}</span>
        </div>
        <p className="dim">{host(record)} · {time(record.at)}{record.channel === 'remote' && ' · ' + t('sources.headless')}</p>
        <p>{record.body}</p>
        {record.error && <p className={failed ? 'delivery-error' : 'dim'}>{record.error}</p>}
        {record.nextAt && record.status === 'retrying' && <p className="dim">{t('deliveries.next', { time: time(record.nextAt) })}</p>}
        {record.history.length > 0 && <details>
          <summary>{t('deliveries.attempts', { n: record.history.length })}</summary>
          <ol>{record.history.map((attempt, index) => <li key={index}>
            {time(attempt.at)} · {state(attempt.status)} {attempt.error}
          </li>)}</ol>
        </details>}
        {armed === record.id && record.status === 'uncertain' && <p role="alert">{t('deliveries.duplicate')}</p>}
        {record.retryable && <div className="delivery-actions">
          {armed === record.id && <button className="btn" onClick={() => setArmed('')}>{t('quit.cancel')}</button>}
          <button className="btn" disabled={!!busy} onClick={() => void retry(record)}>
            {busy === record.id ? t('shell.pending') : armed === record.id ? t('deliveries.confirm') : t('transfer.retryBtn')}
          </button>
        </div>}
      </article>;
    })}
  </section>;
}
