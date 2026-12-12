import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCode2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { request } from '../research/request';
import { slurmFormSchema, type SlurmDraft } from '../research/schema';
import type { SlurmResult } from '../workbench-types';
import { Drawer } from './Drawer';
import { useJobList } from './useJobList';
import './jobs.css';

type Receipt = {
  id: string; name: string; jobId?: string; owner?: string; state?: string; status: string;
  cluster?: string; exitCode?: number | null; signal?: number | null; error?: string; stateError?: string;
  updatedAt: number; cancellation?: 'unknown' | 'requested';
};
type History = { records: Receipt[]; error?: string };
type Preview = { id: string; script: string };
type Cancellation = { owner: string; name: string; submitted: string; jobId: string; token: string };
const columns = ['id', 'name', 'user', 'state', 'elapsed', 'nodes', 'reason'];
const initial = { name: '', cwd: '~', command: '', partition: '', time: '01:00:00', gpus: '1' };
const finalStates = new Set(['succeeded', 'failed', 'cancelled', 'dismissed']);

export default function SlurmBoard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  // Receipts are local. A slow or unavailable scheduler must not hold them back.
  const load = useCallback(() => request<History>('slurmRecords', { serverId }), [serverId]);
  const loadRemote = useCallback(() => request<SlurmResult>('slurmJobs', { serverId }), [serverId]);
  const { data: history, busy, act, loadError, actionError, clearError } = useJobList(load, 15000);
  const { data: jobs, loadError: schedulerError, refresh } = useJobList(loadRemote, 15000);
  const list = schedulerError ? undefined : jobs;
  const [open, setOpen] = useState(false);
  const [jobId, setJobId] = useState('');
  const [output, setOutput] = useState('');
  const [review, setReview] = useState<Cancellation>();
  const [requested, setRequested] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const script = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (!preview || busy) return;
    script.current?.focus({ preventScroll: true });
    script.current?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, [preview, busy]);
  const [limit, setLimit] = useState(10);
  const { register, handleSubmit, reset, formState: { errors } } = useForm<SlurmDraft>({
    resolver: zodResolver(slurmFormSchema), defaultValues: initial,
  });
  const records = history?.records ?? [];
  const invalid = (key: keyof SlurmDraft) => errors[key] && <small role="alert">{t('research.invalidField')}</small>;
  const select = (id: string) => {
    setJobId(id); setOutput(''); setReview(undefined); setRequested(''); clearError();
  };
  const close = () => {
    if (busy) return;
    setOpen(false); setPreview(undefined); clearError();
  };
  const inspect = (log: boolean) => void act(async () => {
    setOutput('');
    if (log) {
      const value = await request<{ text: string }>('slurmLog', { serverId, jobId });
      setOutput(value.text || '—');
    } else {
      const value = await request<{ raw?: string }>('slurmDetail', { serverId, jobId });
      setOutput(value.raw || JSON.stringify(value, null, 2));
    }
  });
  const submit = () => void act(async () => {
    if (!preview) return;
    const value = await request<Receipt>('slurmSubmit', { serverId, id: preview.id });
    setPreview(undefined);
    setOpen(false);
    select(value.jobId || '');
    if (value.status !== 'failed') { reset(initial); void refresh(); }
  });
  const cancel = () => void act(async () => {
    if (!review) return;
    setReview(undefined);
    const result = await request<{ requested: boolean; jobId: string }>('slurmCancel', { serverId, token: review.token });
    if (result.requested) { setRequested(result.jobId); void refresh(); }
  });
  const validId = /^[1-9]\d{0,14}(?:_\d{1,10})?$/.test(jobId);
  const feedback = <>
    {busy && <p role="status">{t('research.loading')}</p>}
    {(actionError || loadError) && <p role="alert" className="job-error">{actionError || loadError}</p>}
  </>;
  const status = (value: string) => t(['running', 'unknown', 'succeeded', 'failed'].includes(value) ? 'research.statuses.' + value :
    value === 'queued' ? 'transfer.queued' : 'slurm.' + value);

  return <>
    <article className="jobs card" id="slurm-jobs">
      <div className="job-header">
        <h2>{t('features.slurm')}</h2>
        <div className="workcenter-actions">
          <button className="btn" disabled={busy} onClick={() => {
            void refresh();
            void act(() => request('slurmReconcile', { serverId }));
          }}>
            <RefreshCw size={15} />{t('monitor.refresh')}
          </button>
          {list?.available && <button className="btn primary" disabled={busy} aria-haspopup="dialog" onClick={() => {
            clearError(); setReview(undefined); setOpen(true);
          }}><FileCode2 size={16} />{t('slurm.new')}</button>}
        </div>
      </div>
      {!open && feedback}
      {schedulerError && <p role="alert" className="job-error">{schedulerError}</p>}
      {!list && !schedulerError && <p role="status">{t('research.loading')}</p>}
      {list && !list.available && <p className="note" role="status">{t('features.slurmUnavailable')}</p>}
      {list?.available && <>
        <div className="workcenter-table"><table>
          <thead><tr>{columns.map((key) => <th key={key}>{t('features.' + key)}</th>)}</tr></thead>
          <tbody>{list.jobs?.map((job) => <tr key={job.id}>
            <td><button className="btn" disabled={busy} onClick={() => select(job.id)}>{job.id}</button></td>
            {columns.slice(1).map((key) => <td key={key}>{job[key]}</td>)}
          </tr>)}</tbody>
        </table></div>
        {!list.jobs?.length && <p className="note">{t('slurm.empty')}</p>}
        {list.output && <pre>{list.output}</pre>}
        <form className="workcenter-form" onSubmit={(e) => { e.preventDefault(); if (validId) inspect(false); }}>
          <label>{t('features.jobId')}<input value={jobId} disabled={busy} required onChange={(e) => select(e.target.value.trim())} /></label>
          <div className="workcenter-actions wide">
            <button className="btn" disabled={!validId || busy}>{t('features.inspect')}</button>
            <button type="button" className="btn" disabled={!validId || busy} onClick={() => inspect(true)}>{t('features.logs')}</button>
            <button type="button" className="btn" disabled={!validId || busy || jobId.includes('_') || !!review || requested === jobId}
              onClick={() => void act(async () => setReview(await request<Cancellation>('slurmCancelReview', { serverId, jobId })))}>{t('slurm.cancel')}</button>
          </div>
        </form>
        <p className="note">{t('features.slurmLogNote')}</p>
        {review && <div className="card">
          <p>{t('slurm.confirm', { name: review.name, user: review.owner, id: review.jobId })}</p>
          <p className="note">{new Date(review.submitted + 'Z').toLocaleString()}</p>
          <div className="workcenter-actions">
            <button className="btn primary" disabled={busy} onClick={() => setReview(undefined)}>{t('slurm.keep')}</button>
            <button className="btn" disabled={busy} onClick={cancel}>{t('slurm.cancelConfirm')}</button>
          </div>
        </div>}
        {requested && <p role="status" className="note">{requested} · {t('slurm.requested')}</p>}
      </>}
    </article>
    {output && <article className="card workcenter-output"><button className="btn" onClick={() => setOutput('')}>{t('settings.close')}</button><pre>{output}</pre></article>}
    {records.length > 0 && <article className="card jobs slurm-receipts">
      <div className="job-header"><h2>{t('slurm.history')}</h2><span className="job-count">{records.length}</span></div>
      <p className="note">{t('slurm.note')}</p>
      {history?.error && <p role="alert">{history.error}</p>}
      {records.slice(0, limit).map((item) => <div key={item.id}>
        <div className="job-header">
          {item.jobId && <button className="btn" disabled={busy || !list?.available} onClick={() => {
            select(item.jobId!);
            document.querySelector<HTMLInputElement>('#slurm-jobs input')?.focus();
          }}>{item.jobId}</button>}
          <b>{item.name}</b><span className="job-status" data-state={item.status}>{status(item.status)}</span>
        </div>
        <p className="note">{[item.owner, item.cluster, item.state, item.exitCode != null && t('features.exitCode') + ' ' + item.exitCode,
          item.signal && 'SIG ' + item.signal, new Date(item.updatedAt).toLocaleString()].filter(Boolean).join(' · ')}</p>
        {!finalStates.has(item.status) && item.cancellation && <p className="note">{t(item.cancellation === 'requested' ? 'slurm.requested' : 'slurm.unconfirmed')}</p>}
        {(item.stateError || item.error) && <p className="job-error">{item.stateError || item.error}</p>}
        {item.status === 'unknown' && <>
          <p className="note">{t('slurm.unconfirmed')} <code>sc-{item.id}</code></p>
          <button className="btn" disabled={busy} onClick={() => {
            if (window.confirm(t('slurm.forgetNote'))) void act(() => request('slurmDismiss', { serverId, id: item.id, confirm: true }));
          }}>{t('slurm.forget')}</button>
        </>}
      </div>)}
      {records.length > limit && <button className="btn" onClick={() => setLimit(limit + 20)}>{t('slurm.more')}</button>}
    </article>}
    {open && createPortal(<Drawer id="slurm" icon={FileCode2} title={t('slurm.new')} onClose={close}>
      <div className="sheet-body jobs">
        <p className="note">{t('slurm.note')}</p>
        <form className="workcenter-form" noValidate onChange={() => { setPreview(undefined); clearError(); }}
          onSubmit={handleSubmit((draft) => act(async () => {
            const value = await request<Preview>('slurmPreview', { serverId, draft });
            setPreview(value);
          }))}>
          <label>{t('features.name')}<input {...register('name')} placeholder="train-01" disabled={busy} aria-invalid={!!errors.name} />{invalid('name')}</label>
          <label>{t('slurm.partition')}<input {...register('partition')} disabled={busy} aria-invalid={!!errors.partition} />{invalid('partition')}</label>
          <label>{t('slurm.time')}<input {...register('time')} disabled={busy} aria-invalid={!!errors.time} />{invalid('time')}</label>
          <label>{t('slurm.gpus')}<input {...register('gpus')} inputMode="numeric" disabled={busy} aria-invalid={!!errors.gpus} />{invalid('gpus')}</label>
          <label className="wide">{t('features.directory')}<input {...register('cwd')} disabled={busy} aria-invalid={!!errors.cwd} />{invalid('cwd')}</label>
          <label className="wide">{t('features.command')}<textarea rows={4} {...register('command')} disabled={busy} aria-invalid={!!errors.command} />{invalid('command')}</label>
          <button className="btn" disabled={busy}>{t('slurm.preview')}</button>
        </form>
        {feedback}
        {preview && <div className="slurm-script">
          <pre tabIndex={-1} ref={script} aria-label={t('slurm.preview')}>{preview.script}</pre>
          <button className="btn primary" onClick={submit} disabled={busy}>{t('slurm.submit')}</button>
        </div>}
      </div>
    </Drawer>, document.body)}
  </>;
}
