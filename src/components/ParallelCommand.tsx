import { useTranslation } from 'react-i18next';
import { memo, useRef, useState } from 'react';
import { Play, Square, Copy, History, Terminal, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useStore, useStoreControls } from '../state';
import { useParallelOutput } from '../hooks/useParallelOutput';
import type { ParallelOutput } from '../types';
import { CommandHistoryDrawer } from './CommandHistoryDrawer';

const Output = memo(function Output({ row }: { row: ParallelOutput }) {
  const { t } = useTranslation();
  const { pushToast } = useStoreControls();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.text);
      pushToast({ level: 'info', title: t('transfer.copied') });
    } catch (error) { pushToast({ level: 'error', title: t('files.opFail'), detail: String(error) }); }
  };
  const reason = row.signal ? t('parallel.signal', { signal: row.signal })
    : row.code !== null ? t('parallel.exit', { code: row.code }) : '';
  return <div className="pc-out" data-status={row.status}>
    <div className="pc-out-head">
      <strong title={row.name}>{row.name}</strong>
      <span className="pc-out-status" data-status={row.status} role="status">
        {t('research.statuses.' + row.status)}{reason && ' · ' + reason}
      </span>
      <button className="btn mini" title={t('parallel.copyOut')} aria-label={t('parallel.copyOut')}
        disabled={!row.text} onClick={() => void copy()}><Copy size={13} /></button>
    </div>
    {row.truncated && <div className="pc-notice">{t('parallel.truncated')}</div>}
    {row.status === 'unknown' && <div className="pc-notice">{t('backend.commandUnknown')}</div>}
    {row.error && <div className="pc-error" role="alert">{row.error}</div>}
    <pre className="pc-out-body mono" tabIndex={0}>{row.text || (row.status === 'running' ? '' : t('parallel.noOut'))}</pre>
  </div>;
});

export function ParallelCommand() {
  const { t } = useTranslation();
  const { servers, pushToast } = useStore();
  const { snapshot, ready, error, refresh } = useParallelOutput();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [cmd, setCmd] = useState('nvidia-smi');
  const [history, setHistory] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const online = servers.filter(s => s.status === 'online');
  const running = snapshot?.status === 'running';
  const targets = running ? new Set(snapshot.rows.map(row => row.serverId)) : picked;
  const selected = online.filter(s => targets.has(s.id)).map(s => s.id);
  const locked = !api || !ready || running || busy;
  const toggle = (id: string) => setPicked(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const perform = async (action: 'run' | 'stop' | 'clear') => {
    if (!api || !ready || inFlight.current) return;
    if (action === 'run' && (running || !selected.length || !cmd.trim())) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (action === 'run') {
        const result = await api.parallelRun(selected, cmd.trim());
        if (!result.ok) pushToast({ level: 'error', title: t('parallel.startFail'), detail: result.error });
      } else if (snapshot) {
        if (action === 'stop') await api.parallelStop(snapshot.runId);
        else await api.parallelClear(snapshot.runId);
      }
    } catch (e) {
      pushToast({ level: 'error', title: t('files.opFail'), detail: String(e) });
    } finally {
      await refresh();
      inFlight.current = false;
      setBusy(false);
    }
  };

  return <div className="pc">
    <section className="pc-panel">
      <div className="pc-top">
        <span className="pc-label">{t('parallel.targets', { a: selected.length, b: online.length })}</span>
        <button className="btn mini" disabled={locked || !online.length}
          onClick={() => setPicked(new Set(online.map(s => s.id)))}>{t('parallel.selectAllOnline')}</button>
        <button className="btn mini" disabled={locked || !picked.size} onClick={() => setPicked(new Set())}>{t('parallel.clear')}</button>
        <button className="btn mini pc-history-toggle" disabled={!api} aria-haspopup="dialog" onClick={() => setHistory(true)}>
          <History size={14} /> {t('parallel.historyTitle')}
        </button>
      </div>
      <div className="pc-servers">
        {servers.map(s => <label key={s.id} className={'pc-server' + (targets.has(s.id) ? ' on' : '') + (s.status !== 'online' ? ' off' : '')}>
          <input type="checkbox" checked={targets.has(s.id)} disabled={locked || s.status !== 'online'} onChange={() => toggle(s.id)} />
          <i className={'dot ' + s.status} />
          <span title={s.name}>{s.name}</span>
        </label>)}
      </div>
      <div className="pc-toolbar">
        <label className="pc-cmd">
          <Terminal size={16} aria-hidden />
          <input ref={input} className="mono" disabled={locked}
            value={running ? snapshot.command : cmd} aria-label={t('parallel.cmdPh')}
            onChange={e => setCmd(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) void perform('run'); }}
            placeholder={running && snapshot.historySkipped ? t('parallel.skipped') : t('parallel.cmdPh')} />
        </label>
        {running ? <button className="btn" disabled={busy} onClick={() => void perform('stop')}>
          <Square size={13} /> {t('parallel.stop')}
        </button> : <button className="btn primary" onClick={() => void perform('run')}
          disabled={locked || !selected.length || !cmd.trim()}>
          <Play size={13} /> {t('parallel.run')}
        </button>}
      </div>
    </section>
    {error && <div className="pc-error" role="alert">{error}
      <button className="btn mini" onClick={() => void refresh()}>{t('transfer.retryBtn')}</button>
    </div>}
    {snapshot ? <>
      <div className="pc-summary">
        <span className="pc-out-status" data-status={snapshot.status} role="status">{t('research.statuses.' + snapshot.status)}</span>
        <code className="mono" title={snapshot.command}>{snapshot.command}</code>
        {!running && <button className="btn mini" disabled={busy} onClick={() => void perform('clear')}>
          <Trash2 size={13} /> {t('parallel.clearOutput')}
        </button>}
      </div>
      {snapshot.status === 'stopped' && <div className="pc-notice">{t('parallel.stopNote')}</div>}
      {snapshot.historySkipped && <div className="pc-notice">{t('parallel.skipped')}</div>}
      {snapshot.historyError && <div className="pc-error" role="alert">{t('workbench.historySaveFail')}</div>}
      <div className="pc-outputs">{snapshot.rows.map(row => <Output key={snapshot.runId + row.serverId} row={row} />)}</div>
    </> : !error && <div className="pc-empty">{t(ready ? 'parallel.emptyHint' : 'research.loading')}</div>}
    {history && <CommandHistoryDrawer disabled={locked} lastResult={running ? undefined : snapshot?.runId}
      onClose={() => setHistory(false)} onFill={command => {
        setCmd(command);
        setHistory(false);
        requestAnimationFrame(() => input.current?.focus());
      }} />}
  </div>;
}
