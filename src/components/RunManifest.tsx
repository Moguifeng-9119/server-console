import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, Download } from 'lucide-react';
import type { Run } from '../research/schema';
import { request } from '../research/request';
import { downloadText } from '../telemetry/history-view';

type Check = { available: boolean; error?: string };
type Manifest = {
  runId: string; capturedAt: number; dataIdentifier: string;
  git: Check & { commit?: string; dirty?: boolean };
  driver: Check & { versions?: string[] };
  runtime: Check & { python?: string; pytorch?: string | null; pytorchCuda?: string | null; pytorchError?: string; kernel?: string };
};

export default function RunManifest({ run, onSaved }: { run: Run; onSaved: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(''), [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [result, setResult] = useState<{ id: string; value?: Manifest; error?: string }>();
  const current = chosen || run.manifests?.[0]?.id || '';
  const { id, serverId } = run;
  useEffect(() => {
    if (!current) return;
    let live = true;
    void request<Manifest>('runManifestGet', { id, serverId, manifestId: current })
      .then((value) => { if (live) setResult({ id: current, value }); })
      .catch((cause) => { if (live) setResult({ id: current, error: String(cause) }); });
    return () => { live = false; };
  }, [current, id, serverId]);
  const capture = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const record = await request<{ id: string }>('runManifestCapture', { id, serverId, dataIdentifier: draft.trim() });
      setChosen(record.id); onSaved();
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const active = result?.id === current ? result : null;
  const record = active?.value;
  const missing = t('shell.unavailable');
  return <section className="manifest-panel">
    <p className="note">{t('research.captureNote')}</p>
    <form className="research-filters" onSubmit={(event) => { event.preventDefault(); void capture(); }}>
      <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={512} aria-label={t('research.dataset')} placeholder={t('research.dataset')} />
      <button disabled={busy} className="btn primary"><Camera size={14} />{busy ? t('research.loading') : t('research.capture')}</button>
    </form>
    {(error || active?.error) && <p role="alert" className="monitor-error">{error || active?.error}</p>}
    {current && <div className="research-filters">
      <select value={current} aria-label={t('research.snapshots')} onChange={(e) => setChosen(e.target.value)}>
        {run.manifests?.map((item) => <option key={item.id} value={item.id}>{new Date(item.at).toLocaleString()} · {item.id.slice(0, 6)}</option>)}
      </select>
      <button className="btn" disabled={!record} onClick={() => downloadText('run-' + id + '-' + current + '.json', JSON.stringify(record, null, 2), 'application/json')}><Download size={14} />JSON</button>
    </div>}
    {current && !active && <span role="status">{t('research.loading')}</span>}
    {record && <>
      <dl className="experiment-facts">
        <dt>{t('research.dataset')}</dt><dd>{record.dataIdentifier || '—'}</dd>
        <dt>Git</dt><dd>{record.git.available ? record.git.commit + ' · ' + t(record.git.dirty ? 'research.dirty' : 'research.clean') : missing}</dd>
        <dt>Python</dt><dd>{record.runtime.python || missing}</dd>
        <dt>PyTorch</dt><dd>{record.runtime.pytorch || record.runtime.pytorchError || missing}</dd>
        <dt>PyTorch CUDA</dt><dd>{record.runtime.pytorchCuda || missing}</dd>
        <dt>NVIDIA</dt><dd>{record.driver.versions?.join(', ') || missing}</dd>
      </dl>
      {[record.git, record.runtime, record.driver].map((part, index) => !part.available && <p key={index} className="note">{part.error}</p>)}
      <details><summary>{t('research.reproduce')} · JSON</summary><pre>{JSON.stringify(record, null, 2)}</pre></details>
    </>}
  </section>;
}
