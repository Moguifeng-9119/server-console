import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell } from 'lucide-react';
import { request } from '../research/request';

type Settings = {
  enabled: boolean; endpoint?: string; configured?: boolean; sessionOnly?: boolean; locked?: boolean;
  types?: string[]; adapter?: string;
};
type Props = { busy: boolean; run: (fn: () => Promise<void>) => Promise<void>; onSuccess: (message: string) => void };

export function NotificationSettings({ busy, run, onSuccess }: Props) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [url, setUrl] = useState(''), [dirty, setDirty] = useState(false), [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    void request<Settings>('notificationGet').then((result) => {
      if (live) { setSettings(result); setError(''); }
    }).catch((reason) => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [revision]);
  const change = (patch: Partial<Settings>) => {
    setSettings((previous) => previous ? { ...previous, ...patch } : previous);
    setDirty(true);
  };
  const save = async (clear = false) => {
    const result = await request<Settings>('notificationSave', { settings: {
      enabled: !clear && settings?.enabled, adapter: settings?.adapter || 'auto', types: settings?.types, url: clear ? '' : url.trim(), clear,
    } });
    setSettings(result); setDirty(false); setUrl(''); onSuccess(t('workbench.saved'));
  };
  const test = async () => {
    const result = await request<{ delivered: boolean; reason?: string }>('notificationTest');
    if (!result.delivered) throw new Error(t('features.notificationNotDelivered') + ' · ' + t('features.notificationReason.' + (result.reason || 'unknown'), { defaultValue: result.reason || 'unknown' }));
    onSuccess(t('features.notificationSent'));
  };
  return <article className="card">
    <h2><Bell size={17} />{t('features.notifications')}</h2>
    <p className="note">{t('deliveries.guide')}</p>
    {error && <p role="alert">{error} <button className="btn" onClick={() => setRevision(revision + 1)}>{t('transfer.retryBtn')}</button></p>}
    {settings && <form className="workcenter-form" onSubmit={(e) => { e.preventDefault(); void run(() => save()); }}>
      <label className="check"><input type="checkbox" disabled={busy} checked={settings.enabled} onChange={(e) => change({ enabled: e.target.checked })} />{t('features.enabled')}</label>
      {settings.types && <label className="check"><input type="checkbox" disabled={busy} checked={settings.types.includes('training-anomaly')} onChange={(e) => {
        const next = new Set(settings.types);
        if (e.target.checked) next.add('training-anomaly'); else next.delete('training-anomaly');
        change({ types: [...next] });
      }} />{t('deliveries.anomaly')}</label>}
      <label>{t('deliveries.adapter')}<select disabled={busy} value={settings.adapter || 'auto'} onChange={(e) => change({ adapter: e.target.value })}>
        <option value="auto">{t('deliveries.auto')}</option><option value="webhook">Webhook</option><option value="feishu">{t('deliveries.feishu')}</option>
      </select></label>
      <label className="wide">{t('features.webhookUrl')}<input type="password" autoComplete="new-password" disabled={busy} placeholder={settings.endpoint || 'https://'} value={url}
        onChange={(e) => { setDirty(true); setUrl(e.target.value); }} /></label>
      {settings.sessionOnly && <small className="wide">{t('deliveries.sessionOnly')}</small>}
      {settings.locked && <small role="alert" className="wide">{t('deliveries.locked')}</small>}
      <div className="wide workcenter-actions">
        <button className="btn primary" disabled={busy}>{t('features.save')}</button>
        <button className="btn" type="button" disabled={busy || dirty} title={dirty ? t('shell.saveFirst') : undefined} onClick={() => void run(test)}>{t('features.sendTest')}</button>
        {(settings.configured || settings.locked) && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => save(true))}>{t('deliveries.clear')}</button>}
      </div>
    </form>}
  </article>;
}
