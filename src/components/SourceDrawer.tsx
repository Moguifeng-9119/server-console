import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useForm } from 'react-hook-form';
import { Cable, Check, RadioTower, ServerCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Server } from '../types';
import { request } from '../research/request';
import { collectorSchema, type CollectorConfig } from '../research/schema';
import { Drawer } from './Drawer';

type Source = Partial<Omit<CollectorConfig, 'token'>> & {
  mode: 'ssh' | 'headless'; sessionOnly: boolean; configured?: boolean; alertsManaged?: boolean; lastAt?: number; error?: string; unresolved?: boolean;
};
type Props = { servers: Server[]; server: Server; onClose: () => void; onChange: () => void };

export default function SourceDrawer({ servers, server, onClose, onChange }: Props) {
  const { t, i18n } = useTranslation();
  const [current, setCurrent] = useState<Source>();
  const [mode, setMode] = useState<Source['mode']>('ssh');
  const [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  const { register, watch, reset, setError: invalid, clearErrors, handleSubmit, formState: { isSubmitting, errors } } = useForm<CollectorConfig>();
  const pending = useRef(false);
  const serverId = server.id;
  const fields = (value: Source) => ({ gatewayId: value.gatewayId || serverId, remoteId: value.remoteId || '', port: value.port || 9187, token: '' });
  useEffect(() => {
    let live = true;
    void request<Source>('sourceGet', { serverId }).then((value) => {
      if (!live) return;
      setMode(value.mode); setCurrent(value); setError('');
      reset({ gatewayId: value.gatewayId || serverId, remoteId: value.remoteId || '', port: value.port || 9187, token: '' });
    }).catch((reason) => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [serverId, revision, reset]);
  const [gatewayId, remoteId, port] = watch(['gatewayId', 'remoteId', 'port']);
  const reuse = current?.configured && current.gatewayId === gatewayId && current.remoteId === remoteId && current.port === port;
  const save = handleSubmit(async (config) => {
    if (!current || pending.current) return;
    if (mode === 'headless') {
      const result = reuse && !config.token ? collectorSchema.omit({ token: true }).safeParse(config) : collectorSchema.safeParse(config);
      if (!result.success) {
        for (const issue of result.error.issues) {
          const key = issue.path[0] as keyof CollectorConfig;
          invalid(key, { type: 'validate', message: t('sources.invalid.' + key) });
        }
        return;
      }
    }
    pending.current = true; setError(''); setSaved(false);
    try {
      const value = await request<Source>('sourceSave', { mode, serverId, ...(mode === 'headless' ? config : {}) });
      setCurrent(value); reset(fields(value)); setSaved(true); onChange();
    } catch (reason) { setError(String(reason)); }
    finally { pending.current = false; }
  });
  return createPortal(<Drawer id="source" icon={ServerCog} title={t('sources.title')} onClose={onClose}>
    <div className="sheet-body">
      <div className="source-host"><strong>{server.name}</strong><span className="dim">{server.host}</span></div>
      {!current && !error && <p role="status">{t('research.loading')}</p>}
      {current?.unresolved && <p role="alert" className="inline-status">{t('sources.recover')}</p>}
      {!!current && <form className="source-form" onSubmit={save} noValidate onChange={() => { setSaved(false); setError(''); }}>
        <fieldset disabled={isSubmitting}>
          <div className="seg" role="group" aria-label={t('sources.title')}>
            {(['ssh', 'headless'] as const).map((option) => <button key={option} type="button" aria-pressed={mode === option}
              className={mode === option ? 'on' : ''} onClick={() => { setMode(option); clearErrors(); setSaved(false); setError(''); }}>
              {option === 'ssh' ? <Cable size={15} /> : <RadioTower size={15} />}{t('sources.' + option)}
            </button>)}
          </div>
          <p className="dim">{t(mode === 'ssh' ? 'sources.directNote' : 'sources.note')}</p>
          {mode === 'headless' && <div className="source-fields">
            <label>{t('sources.gateway')}<select {...register('gatewayId')}>
              {servers.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.host}</option>)}
            </select>{errors.gatewayId && <small role="alert">{errors.gatewayId.message}</small>}</label>
            <label>{t('sources.remoteId')}<input autoComplete="off" placeholder="lab-gpu" {...register('remoteId')} />
              {errors.remoteId && <small role="alert">{errors.remoteId.message}</small>}</label>
            <label>{t('sources.port')}<input type="number" min="1" max="65535" {...register('port', { valueAsNumber: true })} />
              {errors.port && <small role="alert">{errors.port.message}</small>}</label>
            <label>{t('sources.token')}<input type="password" autoComplete="new-password" placeholder={reuse ? t('sources.reuse') : 'SC_MONITOR_TOKEN'} {...register('token')} />
              {errors.token && <small role="alert">{errors.token.message}</small>}</label>
            {current.sessionOnly && <span className="dim">{t('sources.sessionOnly')}</span>}
            {current.mode === 'headless' && current.alertsManaged && <span className="dim">{t('sources.managed')}</span>}
          </div>}
          <div className="source-actions">
            <button className="btn" type="button" onClick={onClose}>{t('settings.close')}</button>
            <button className="btn primary" disabled={!current.unresolved && mode === 'ssh' && current.mode === 'ssh'}>
              {t(isSubmitting ? 'shell.pending' : mode === 'headless' ? 'sources.verify' : 'features.save')}
            </button>
          </div>
        </fieldset>
      </form>}
      {saved && <p role="status" className="source-saved"><Check size={15} />{t('workbench.saved')}</p>}
      {current?.mode === 'headless' && current.lastAt && <p className="dim">{t('workbench.updated', { time: new Date(current.lastAt).toLocaleString(i18n.language) })}</p>}
      {(error || current?.error) && <div role="alert" className="inline-status">
        {error || current?.error}
        {!current && <button type="button" className="btn" onClick={() => setRevision(revision + 1)}>{t('transfer.retryBtn')}</button>}
      </div>}
    </div>
  </Drawer>, document.body);
}
