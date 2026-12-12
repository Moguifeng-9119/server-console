import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowDown, ArrowUp, FolderOpen, ListOrdered, ListPlus, Pause, Play, RefreshCw, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { request } from '../research/request';
import { taskFormSchema, type TaskDraft } from '../research/schema';
import type { WorkspaceTask } from '../workbench-types';
import { Drawer } from './Drawer';
import { useJobList } from './useJobList';
import './jobs.css';

type Props = {
  serverId: string;
  onFiles: (serverId: string, path?: string) => void;
  onTerminal: (serverId: string, command?: string) => void;
};
type Snapshot = {
  tasks: WorkspaceTask[]; revision: number; ids: string[]; busy: boolean; paused: boolean;
  stopOnFailure: boolean; reason: '' | 'failed' | 'stopped' | 'launch'; error: string;
};
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const days = [0, 1, 2, 3, 4, 5, 6];

export default function TaskBoard({ serverId, onFiles, onTerminal }: Props) {
  const { t } = useTranslation();
  const load = useCallback(async () => {
    const snapshot = await request<Snapshot>('queueSnapshot', { serverId });
    if (!Array.isArray(snapshot?.tasks) || !Array.isArray(snapshot?.ids) || !Number.isSafeInteger(snapshot.revision)
        || snapshot.tasks.some((task) => !task || typeof task.id !== 'string' || task.serverId !== serverId)) {
      throw new Error(t('queue.unavailable'));
    }
    return snapshot;
  }, [serverId, t]);
  const { data, busy, act, refresh, loadError, actionError } = useJobList(load, 3000);
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<{ title: string; text: string }>();
  const [schedule, setSchedule] = useState({ enabled: false, start: '00:00', end: '06:00', days });
  const id = useRef('');
  const { register, handleSubmit, reset, formState: { errors } } = useForm<TaskDraft>({
    resolver: zodResolver(taskFormSchema), defaultValues: { name: '', command: '', cwd: '~', gpu: '' },
  });
  const invalid = (key: keyof TaskDraft) => errors[key] && <small role="alert">{t('research.invalidField')}</small>;
  const save = handleSubmit((values) => act(async () => {
    id.current ||= crypto.randomUUID();
    await request('taskSave', { serverId, ...values, id: id.current, schedule: schedule.enabled ? schedule : undefined });
    id.current = '';
    reset();
    setSchedule({ enabled: false, start: '00:00', end: '06:00', days });
  }));
  const change = (action: string, extra?: Record<string, unknown>) =>
    void act(() => request('queueChange', { serverId, revision: data?.revision, action, ...extra }));
  const taskCall = (operation: string, id: string) => void act(() => request(operation, { serverId, id }));
  const status = (task: WorkspaceTask) => task.preparing ? t('research.statuses.starting') : task.status === 'saved' ?
    t(task.schedule?.enabled ? 'features.waitingWindow' : 'workbench.saved') : t('research.statuses.' + task.status);
  const byId = new Map(data?.tasks.map((task) => [task.id, task]));
  const queue = data?.ids.map((id) => byId.get(id)) || [];
  const disabled = busy || !data || data.busy || !!loadError;
  const scheduleError = schedule.enabled && (!schedule.days.length || !schedule.start || !schedule.end || schedule.start === schedule.end);
  const feedback = <>
    {busy && <p role="status">{t('research.loading')}</p>}
    {(actionError || loadError || data?.error) && <p role="alert" className="job-error">{actionError || loadError || data?.error}</p>}
    {data?.reason && <p role="status" className="job-error">{t('queue.' + data.reason)}</p>}
  </>;

  return <>
    <article className="card jobs">
      <div className="job-header">
        <h2>{t('features.newTask')}</h2>
        <button className="btn" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}>
          <ListOrdered size={16} />{t('queue.title')}<span className="job-count">{data ? queue.length : '—'}</span>
          {queue.length > 0 && t(data?.paused ? 'transfer.paused' : 'research.statuses.active')}
        </button>
      </div>
      {!open && feedback}
      <details className="workcenter-create">
        <summary>{t('features.create')}</summary>
        <form className="workcenter-form" onSubmit={save} noValidate>
          <label>{t('features.name')}<input {...register('name')} disabled={busy} aria-invalid={!!errors.name} />{invalid('name')}</label>
          <label>{t('features.directory')}<input {...register('cwd')} disabled={busy} aria-invalid={!!errors.cwd} />{invalid('cwd')}</label>
          <label>CUDA_VISIBLE_DEVICES<input {...register('gpu')} disabled={busy} aria-invalid={!!errors.gpu} placeholder="0,1" />{invalid('gpu')}</label>
          <label className="wide">{t('features.command')}<textarea {...register('command')} disabled={busy} aria-invalid={!!errors.command} />{invalid('command')}</label>
          <fieldset className="workcenter-form schedule-row wide" disabled={busy}>
            <label className="check"><input type="checkbox" checked={schedule.enabled} onChange={(e) => setSchedule({ ...schedule, enabled: e.target.checked })} />{t('features.scheduleToggle')}</label>
            {schedule.enabled && <>
              <label>{t('features.scheduleStart')}<input type="time" value={schedule.start} onChange={(e) => setSchedule({ ...schedule, start: e.target.value })} /></label>
              <label>{t('features.scheduleEnd')}<input type="time" value={schedule.end} onChange={(e) => setSchedule({ ...schedule, end: e.target.value })} /></label>
              <div className="wide day-picker" role="group" aria-label={t('features.scheduleDays')}>
                {days.map((day) => {
                  const selected = schedule.days.includes(day);
                  return <button type="button" key={day} aria-pressed={selected} className={selected ? 'on' : ''}
                    onClick={() => setSchedule({ ...schedule, days: selected ? schedule.days.filter((d) => d !== day) : [...schedule.days, day].sort() })}>{t('features.d' + day)}</button>;
                })}
              </div>
              {scheduleError && <small className="wide" role="alert">{t('queue.schedule')}</small>}
              <p className="note wide">{t('features.scheduleNote')}</p>
            </>}
          </fieldset>
          <button className="btn primary" disabled={busy || scheduleError}>{t('features.saveTask')}</button>
        </form>
      </details>
    </article>
    {log && <article className="card workcenter-output"><button className="btn" onClick={() => setLog(undefined)}>{t('settings.close')}</button><h2>{log.title}</h2><pre>{log.text}</pre></article>}
    <div className="workcenter-grid jobs">
      {data?.tasks.slice().reverse().map((task) => {
        const { id } = task, slot = data.ids.indexOf(id);
        const live = ['starting', 'running', 'unknown'].includes(task.status);
        const issue = task.recoveryError || task.error || task.stateError || task.runError || task.logError;
        return <article key={id} className="card task-card">
          <h2>{task.name}<span className="job-status" data-state={task.status}>{slot >= 0 && !task.remoteId && !task.preparing ? t('transfer.queued') : status(task)}</span></h2>
          {task.schedule?.enabled && <p className="resource-line"><b>{task.schedule.start}–{task.schedule.end}</b><span>{task.schedule.days.length === 7 ? t('features.everyDay') : task.schedule.days.map((d) => t('features.d' + d)).join(' ')}</span></p>}
          <p className="mono">{task.cwd}{task.gpu && ' · GPU ' + task.gpu}</p>
          <pre>{task.command}</pre>
          {task.exitCode != null && <p>{t('features.exitCode')} · {task.exitCode}</p>}
          {issue && <p className="job-error">{issue}</p>}
          <div className="workcenter-actions">
            {slot >= 0 ? <button className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}><ListOrdered size={15} />{t('queue.title')} · {slot + 1}</button> :
              !task.preparing && !task.schedule?.enabled && (!task.remoteId || (live && !queue.length)) && <button className="btn" disabled={disabled} onClick={() => change('add', { id })}>
                <ListPlus size={15} />{t('queue.add')}
              </button>}
            {!task.preparing && !task.remoteId && slot < 0 && <button className="btn primary" disabled={busy} onClick={() => taskCall('taskStart', id)}><Play size={13} />{t('features.start')}</button>}
            {live && <>
              <button className="btn" disabled={busy} onClick={() => taskCall('taskStatus', id)}><RefreshCw size={13} />{t('monitor.refresh')}</button>
              <button className="btn" disabled={busy} onClick={() => { if (window.confirm(t('queue.stop', { name: task.name }))) taskCall('taskStop', id); }}>{t('features.stop')}</button>
            </>}
            {task.remoteId && <button className="btn" disabled={busy} onClick={() => void act(async () => {
              const result = await request<{ text: string }>('taskLog', { serverId, id });
              setLog({ title: task.name, text: result.text });
            })}>{t('features.logs')}</button>}
            <button className="btn" onClick={() => onFiles(serverId, task.cwd === '~' ? undefined : task.cwd)}><FolderOpen size={13} />{t('nav.files')}</button>
            <button className="btn" onClick={() => onTerminal(serverId, task.sessionName && live ? 'tmux attach-session -t ' + quote(task.sessionName) : task.cwd === '~' ? 'cd' : 'cd -- ' + quote(task.cwd))}><Terminal size={13} />{t('features.openTerminal')}</button>
            {!task.preparing && !live && slot < 0 && <button className="btn" disabled={busy} onClick={() => { if (window.confirm(t('queue.delete', { name: task.name }))) taskCall('taskDelete', id); }}>{t('features.remove')}</button>}
          </div>
        </article>;
      })}
    </div>
    {open && createPortal(<Drawer id="queue" title={t('queue.title')} icon={ListOrdered} onClose={() => setOpen(false)}>
      <div className="sheet-body jobs">
        <div className="job-header">
          <button className="btn primary" disabled={!data || !queue.length || busy || (data.paused && disabled)} onClick={() => change(data?.paused ? 'run' : 'pause')}>
            {data?.paused ? <Play size={15} /> : <Pause size={15} />}{t(data?.paused ? 'queue.run' : 'queue.pause')}
          </button>
          <button className="btn" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} />{t('monitor.refresh')}</button>
        </div>
        <p className="note">{t('queue.note')}</p>
        {feedback}
        <label className="job-policy"><input type="checkbox" checked={data?.stopOnFailure ?? true} disabled={disabled}
          onChange={(e) => change('policy', { stopOnFailure: e.target.checked })} />{t('queue.policy')}</label>
        {!data ? !loadError && <p role="status">{t('research.loading')}</p> : !queue.length && <p className="note">{t('queue.empty')}</p>}
        <ol className="job-order">
          {queue.map((task, i) => {
            const id = data!.ids[i];
            return <li key={id}>
              <span className="job-count">{i + 1}</span>
              <div>
                <div className="job-header"><strong>{task?.name || id}</strong><span className="job-status" data-state={task?.status}>
                  {!task ? t('research.statuses.unknown') : task.preparing || task.remoteId ? status(task) : t('transfer.queued')}
                </span></div>
                {task && <pre>{task.command}</pre>}
                {(task?.error || task?.recoveryError) && <p className="job-error">{task.recoveryError || task.error}</p>}
                <div className="workcenter-actions">
                  {!task?.remoteId && <>
                    <button className="btn" disabled={disabled || !i || !!queue[i-1]?.remoteId} aria-label={t('queue.up')} title={t('queue.up')} onClick={() => change('up', { id })}><ArrowUp size={15} /></button>
                    <button className="btn" disabled={disabled || i === queue.length - 1 || !!queue[i+1]?.remoteId} aria-label={t('queue.down')} title={t('queue.down')} onClick={() => change('down', { id })}><ArrowDown size={15} /></button>
                  </>}
                  <button className="btn" disabled={disabled || (!!task?.remoteId && !data?.paused)}
                    onClick={() => change('remove', { id })}>{t(task?.remoteId ? 'queue.detach' : 'features.remove')}</button>
                </div>
              </div>
            </li>;
          })}
        </ol>
      </div>
    </Drawer>, document.body)}
  </>;
}
