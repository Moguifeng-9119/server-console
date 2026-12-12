import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { History, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { CommandHistoryEntry } from '../types';
import { Drawer } from './Drawer';

interface Props {
  disabled: boolean;
  lastResult?: string;
  onFill: (command: string) => void;
  onClose: () => void;
}

export function CommandHistoryDrawer({ disabled, lastResult, onFill, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const [history, setHistory] = useState<CommandHistoryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [writeError, setWriteError] = useState('');
  const [version, setVersion] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { search.current?.focus(); }, []);

  useEffect(() => {
    if (!api || writing) return;
    const client = api;
    let active = true;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await client.cmdHistoryList(query);
        if (!active) return;
        if (!result.ok || !Array.isArray(result.data)) throw new Error(result.error || t('files.opFail'));
        setHistory(result.data);
        setError('');
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        if (active) setLoading(false);
      }
    }, query ? 140 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [query, lastResult, writing, t, version]);

  const remove = async (id?: string) => {
    if (!api || writing) return;
    setWriting(true);
    setWriteError('');
    setConfirm(false);
    try {
      const result = id ? await api.cmdHistoryDelete(id) : await api.cmdHistoryClear();
      if (!result.ok || !result.data) throw new Error(result.error || t('files.opFail'));
      setQuery(previous => id ? previous : '');
    } catch (e) {
      setWriteError(String(e));
    } finally { setWriting(false); }
  };

  const tools = <div className="pc-history-tools">
    <label className="pc-search">
      <Search size={15} aria-hidden />
      <input type="search" ref={search} value={query} aria-label={t('parallel.historySearch')}
        placeholder={t('parallel.historySearch')} onChange={e => { setQuery(e.target.value); setConfirm(false); }} />
    </label>
    {confirm ? <div className="pc-history-confirm" role="alert">
      <span>{t('parallel.clearConfirm')}</span>
      <button className="btn mini" onClick={() => setConfirm(false)}>{t('ctx.cancel')}</button>
      <button className="btn mini primary" onClick={() => void remove()}>{t('parallel.historyClear')}</button>
    </div> : <button className="btn mini pc-history-clear" disabled={writing || loading || !history.length}
      onClick={() => setConfirm(true)}>{t('parallel.historyClear')}</button>}
  </div>;

  return createPortal(<Drawer id="commands" icon={History} title={t('parallel.historyTitle')} onClose={onClose} tools={tools}>
    <div className="sheet-body pc-history" aria-busy={loading || writing}>
      {writeError && <div className="pc-error" role="alert">{writeError}</div>}
      {error && <div className="pc-error" role="alert">{error}
        <button className="btn mini" onClick={() => setVersion(v => v + 1)}>{t('transfer.retryBtn')}</button>
      </div>}
      {loading ? <div className="pc-history-empty">{t('research.loading')}</div>
        : !history.length && !error ? <div className="pc-history-empty">{t(query ? 'parallel.noMatch' : 'parallel.historyEmpty')}</div>
        : history.map(entry => {
          // Older files did not record truncation at the 4,096 character limit.
          const partial = (entry.truncated ?? entry.command.length >= 4096) || /[\r\n]/.test(entry.command);
          const hosts = entry.servers.join(', ');
          const status = entry.status ?? (entry.ok ? 'succeeded' : 'failed');
          return <div key={entry.id} className="pc-history-row">
            <button className="pc-history-cmd" title={t(partial ? 'parallel.partial' : 'parallel.historyFill')}
              disabled={disabled || writing || partial} onClick={() => onFill(entry.command)}>
              <span className="pc-history-line">
                <span className="pc-history-meta" title={hosts}>{hosts}</span>
                <time>{new Date(entry.at).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</time>
              </span>
              <span className="mono">{entry.command}</span>
              <span className="pc-out-status" data-status={status}>{t('research.statuses.' + status)}</span>
              {partial && <span className="pc-notice">{t('parallel.partial')}</span>}
            </button>
            <button className="sheet-icon" title={t('parallel.historyDelete')} aria-label={t('parallel.historyDelete')}
              disabled={writing} onClick={() => void remove(entry.id)}><Trash2 size={14} /></button>
          </div>;
        })}
    </div>
  </Drawer>, document.body);
}
