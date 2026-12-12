import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslation } from 'react-i18next';
import { FolderOpen, FolderPlus, Pencil, Plus, Terminal } from 'lucide-react';
import { api } from '../api';
import type { Server } from '../types';
import type { ExperimentWorkspace, WorkspaceTask } from '../workbench-types';
import { absoluteRemotePath, workspaceFormSchema, type WorkspaceFormInput, type WorkspaceFormOutput } from '../research/schema';
import { request } from '../research/request';
import { Drawer } from './Drawer';

type Props = {
  server: Server;
  workspaces: ExperimentWorkspace[];
  tasks: WorkspaceTask[];
  refresh: () => void;
  onRemove: (id: string) => void;
  onRuns: (id: string) => void;
  onOpen: (item: ExperimentWorkspace, view: 'term' | 'files' | 'service') => void;
};

function WorkspaceDrawer({ server, tasks, item, onClose, onSaved }: Pick<Props, 'server' | 'tasks'> & {
  item: ExperimentWorkspace | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const touchedPath = useRef(false);
  const saving = useRef(false);
  const [homeFailed, setHomeFailed] = useState(false);
  const [saveError, setSaveError] = useState('');
  const { register, resetField, handleSubmit, formState: { errors, isDirty, isSubmitting } } =
    useForm<WorkspaceFormInput, unknown, WorkspaceFormOutput>({
      resolver: zodResolver(workspaceFormSchema),
      defaultValues: {
        name: item?.name ?? '', cwd: item?.cwd ?? '', gpu: item?.gpu ?? '', taskId: item?.taskId ?? '',
        sessionName: item?.sessionName ?? '', logPath: item?.logPath ?? '',
        remotePort: item?.remotePort?.toString() ?? '', localPort: item?.localPort?.toString() ?? '',
      },
    });
  const serverId = server.id;
  useEffect(() => {
    if (item || !api) return;
    let disposed = false;
    void api.sftpHome(serverId).then((result) => {
      if (disposed || touchedPath.current) return;
      const home = absoluteRemotePath.safeParse(result.ok && result.data);
      if (home.success) resetField('cwd', { defaultValue: home.data });
      else setHomeFailed(true);
    }).catch(() => { if (!disposed && !touchedPath.current) setHomeFailed(true); });
    return () => { disposed = true; };
  }, [serverId, item, resetField]);
  const close = () => {
    if (!saving.current && !isSubmitting && (!isDirty || window.confirm(t('features.workspaceDiscard')))) onClose();
  };
  const save = handleSubmit(async (value) => {
    if (saving.current) return;
    saving.current = true; setSaveError('');
    try {
      const result = await request<ExperimentWorkspace>('workspaceSave', { serverId, workspace: {
        ...value, id: item?.id, serverId, remotePort: value.remotePort || undefined, localPort: value.localPort || undefined,
      } });
      if (!result?.id || result.serverId !== serverId) throw new Error(t('research.workspaceUnavailable'));
      onSaved();
    } catch (error) { setSaveError(String(error)); }
    finally { saving.current = false; }
  });
  const field = (key: Exclude<keyof WorkspaceFormInput, 'taskId'>) => {
    const isPort = key === 'remotePort' || key === 'localPort';
    const path = key === 'cwd' || key === 'logPath';
    const problem = isPort ? 'sources.invalid.port' : path ? 'features.workspacePathInvalid'
      : key === 'name' ? 'features.workspaceNameHint' : 'research.invalidField';
    return <label className={path || key === 'name' ? 'wide' : ''}>
      <span>{t('features.' + key)}</span>
      <input {...register(key, key === 'cwd' ? { onChange: () => { touchedPath.current = true; setHomeFailed(false); } } : {})}
        required={key === 'name' || key === 'cwd'} spellCheck={false} inputMode={isPort ? 'numeric' : 'text'}
        aria-invalid={!!errors[key]} aria-describedby={errors[key] ? 'workspace-error-' + key : undefined} />
      {errors[key] && <small id={'workspace-error-' + key} role="alert">{t(problem)}</small>}
      {key === 'cwd' && homeFailed && !errors.cwd && <span role="status">{t('features.workspaceHomeMissing')}</span>}
    </label>;
  };
  return createPortal(<Drawer id="workspace" icon={item ? Pencil : FolderPlus}
    title={t(item ? 'features.workspaceEdit' : 'features.newWorkspace')} onClose={close}>
    <div className="sheet-body">
      <div className="source-host"><strong>{server.name}</strong><span className="dim">{server.host}</span></div>
      <form className="source-form workspace-form" onSubmit={save} noValidate>
        <fieldset disabled={isSubmitting}>
          <div className="source-fields">
            {field('name')}{field('cwd')}{field('gpu')}{field('sessionName')}
          </div>
          <h4>{t('features.workspaceOptional')}</h4>
          <div className="source-fields">
            <label className="wide">{t('features.associatedTask')}
              <select {...register('taskId')} aria-invalid={!!errors.taskId}>
                <option value="">—</option>
                {item?.taskId && !tasks.some((task) => task.id === item.taskId) && <option value={item.taskId}>{item.taskId}</option>}
                {tasks.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}
              </select>
              {errors.taskId && <small role="alert">{t('research.invalidField')}</small>}
            </label>
            {field('logPath')}{field('remotePort')}{field('localPort')}
          </div>
          {saveError && <p className="inline-status" role="alert">{saveError}</p>}
          <div className="source-actions">
            <button type="button" className="btn" onClick={close}>{t('settings.close')}</button>
            <button type="submit" className="btn primary">{t(isSubmitting ? 'shell.pending' : 'features.save')}</button>
          </div>
        </fieldset>
      </form>
    </div>
  </Drawer>, document.body);
}

export default function WorkspacePanel({ server, workspaces, tasks, refresh, onRemove, onRuns, onOpen }: Props) {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<ExperimentWorkspace | null | undefined>();
  const [saved, setSaved] = useState(false);
  const edit = (item: ExperimentWorkspace | null) => { setEditor(item); setSaved(false); };
  return <>
    <article className="card workspace-intro">
      <p className="note">{t('features.workspaceNote')}</p>
      <button type="button" className="btn primary" disabled={!api} onClick={() => edit(null)}>
        <Plus size={15} />{t('features.newWorkspace')}
      </button>
    </article>
    {saved && <span className="note" role="status">{t('workbench.saved')}</span>}
    <div className="workcenter-grid">{workspaces.map((w) =>
      <article className="card workspace-card" key={w.id}>
        <h2>{w.name}<span className="badge">{w.gpu ? 'GPU ' + w.gpu : t('features.workspace')}</span></h2>
        <p className="mono">{w.cwd}</p>
        {w.taskId && <p>{t('features.associatedTask')}: {tasks.find((task) => task.id === w.taskId)?.name || w.taskId}</p>}
        {w.sessionName && <p>tmux · {w.sessionName}</p>}
        {w.logPath && <p className="mono">{w.logPath}</p>}
        <div className="workcenter-actions">
          <button className="btn" onClick={() => onRuns(w.id)}>{t('research.title')}</button>
          <button className="btn primary" onClick={() => onOpen(w, 'term')}><Terminal size={13} />{t('features.openTerminal')}</button>
          <button className="btn" onClick={() => onOpen(w, 'files')}><FolderOpen size={13} />{t('nav.files')}</button>
          {w.remotePort && <button className="btn" onClick={() => onOpen(w, 'service')}>{t('features.openTunnel')}</button>}
          <button className="btn" onClick={() => edit(w)}><Pencil size={13} />{t('serverManager.edit')}</button>
          <button className="btn danger" onClick={() => {
            if (window.confirm(t('features.workspaceRemove', { name: w.name }))) { setSaved(false); onRemove(w.id); }
          }}>{t('features.remove')}</button>
        </div>
      </article>)}</div>
    {!workspaces.length && <p className="note">{t('features.noWorkspaces')}</p>}
    {editor !== undefined && <WorkspaceDrawer server={server} tasks={tasks} item={editor}
      onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); setSaved(true); refresh(); }} />}
  </>;
}
