import { useEffect, useRef, useState } from 'react';
import { Archive, Download, FileUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { request } from '../research/request';
import {
  exportPresentationBackup, stagePresentationImport, settlePresentationImport, validatePresentationBackup,
  type ImportReceipt,
} from '../telemetry/config-backup';
import { downloadText } from '../telemetry/history-view';

type Props = { busy: boolean; run: (fn: () => Promise<void>) => Promise<void>; revision: number };
type Result = ImportReceipt & { at: number; error?: string };
type Preview = { servers: number; workspaces: number; rules: number; watches: number; templates: number; preferences: number };
const maxBytes = 4 * 1024 * 1024;
const labels = {
  servers: 'nav.servers', workspaces: 'features.workspaces', rules: 'features.alertRules',
  watches: 'features.gpuReminder', templates: 'features.commandTemplates', preferences: 'features.backupPreferences',
};

export function BackupPanel({ busy, run, revision }: Props) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<{ backup: Record<string, unknown>; counts: Preview; id: string } | null>(null);
  const [receipts, setReceipts] = useState<Result[]>([]);
  const [lookupError, setLookupError] = useState('');
  const [message, setMessage] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!api) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const results = await request<Result[]>('backupResults');
        if (!disposed) { setReceipts(Array.isArray(results) ? results : []); setLookupError(''); }
      } catch (error) { if (!disposed) setLookupError(String(error)); }
      finally { if (!disposed) timer = setTimeout(load, 5000); }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [revision]);

  const download = async () => {
    const result = await request<Record<string, unknown>>('backupExport');
    result.presentation = exportPresentationBackup(localStorage);
    const json = JSON.stringify(result, null, 2);
    if (new Blob([json]).size > maxBytes) throw new Error(t('features.backupTooLarge'));
    downloadText('server-console-backup.json', json, 'application/json');
    const skipped = Number(result.omittedUnlinked);
    setMessage(skipped > 0 ? t('features.backupSkipped', { n: skipped }) : t('features.backupExported'));
  };
  const preview = async () => {
    if (!file) return;
    if (file.size > maxBytes) throw new Error(t('features.backupTooLarge'));
    const source = await file.text();
    let backup: Record<string, unknown>;
    let presentation: Record<string, string>;
    try {
      backup = JSON.parse(source);
      presentation = validatePresentationBackup(backup?.presentation);
    } catch { throw new Error(t('features.backupInvalid')); }
    const result = await request<{ servers: number; workspaces: number; applied: boolean }>('backupImport', { backup, apply: false });
    if (input.current?.files?.[0] !== file) return;
    if (result?.applied !== false || !Number.isInteger(result.servers) || !Number.isInteger(result.workspaces)) {
      throw new Error(t('features.backupInvalid'));
    }
    const state = backup.state as Record<string, unknown[]> | undefined;
    const counts = {
      servers: result.servers, workspaces: result.workspaces, preferences: Object.keys(presentation).length,
      rules: state?.rules?.length ?? 0, watches: state?.watches?.length ?? 0, templates: state?.templates?.length ?? 0,
    };
    setReview({ backup, counts, id: crypto.randomUUID() });
  };
  const apply = async () => {
    if (!review || !file || input.current?.files?.[0] !== file) return;
    const { id, backup } = review;
    // Keep the same ID on retry. Losing a reply must not reapply the import.
    stagePresentationImport(localStorage, id, backup.presentation);
    const result = await request<ImportReceipt>('backupImport', { backup, apply: true, operationId: id });
    if (result?.operationId !== id || result.status !== 'committed') {
      if (result?.operationId === id && result.status === 'failed') settlePresentationImport(localStorage, result);
      throw new Error(t('features.backupUnconfirmed'));
    }
    try { settlePresentationImport(localStorage, result); }
    catch { throw new Error(t('features.backupRestoreFailed')); }
    if (!input.current) return;
    input.current.value = '';
    setFile(null); setReview(null); setMessage(t('features.backupImportedRestart'));
  };
  return <article className="card backup-panel">
    <h2><Archive size={17} />{t('features.backup')}</h2>
    <p className="note">{t('features.backupNote')}</p>
    <div className="workcenter-actions">
      <button type="button" className="btn" disabled={!api || busy} onClick={() => void run(download)}>
        <Download size={14} />{t('features.exportBackup')}
      </button>
      <label className="btn backup-picker">
        <FileUp size={14} />{t('features.importBackup')}
        <input type="file" ref={input} disabled={!api || busy} accept="application/json,.json" onChange={(e) => {
          setFile(e.target.files?.[0] ?? null); setReview(null); setMessage('');
        }} />
      </label>
      {file && <span className="mono backup-name">{file.name}</span>}
      {file && !review && <button type="button" className="btn" disabled={busy} onClick={() => void run(preview)}>{t('features.preview')}</button>}
    </div>
    {review && <div className="backup-preview">
      <dl>{(Object.keys(labels) as Array<keyof Preview>).map((key) =>
        <div key={key}><dt>{t(labels[key])}</dt><dd>{review.counts[key]}</dd></div>)}</dl>
      <p>{t('features.backupReview')}</p>
      <button type="button" className="btn primary" disabled={busy} onClick={() => void run(apply)}>
        {t(busy ? 'shell.pending' : 'features.confirmImport')}
      </button>
    </div>}
    {message && <p role="status" className="note">{message}</p>}
    {lookupError && <p role="alert" className="monitor-error">{lookupError}</p>}
    {receipts.length > 0 && <ul className="backup-receipts">{receipts.slice(0, 5).map((item) =>
      <li key={item.operationId}><time>{new Date(item.at).toLocaleString()}</time>
        <span className={item.status === 'committed' ? '' : 'failed'}>{item.status === 'committed'
          ? t('features.backupImported') : t('features.notificationReason.failed')} {item.error}</span></li>)}</ul>}
  </article>;
}
