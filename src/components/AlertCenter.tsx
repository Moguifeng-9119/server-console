import { lazy, Suspense, useState } from 'react';
import { Bell, CheckCircle2, CircleAlert, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../state';
import { Drawer } from './Drawer';

const DeliveryCenter = lazy(() => import('./DeliveryCenter'));

export function AlertCenter({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const { alertRecords, demo, servers } = useStore();
  const { t, i18n } = useTranslation();
  const [section, setSection] = useState<'active' | 'all' | 'delivery'>('active');
  const activeOnly = section === 'active';
  const [query, setQuery] = useState('');
  const text = query.trim().toLocaleLowerCase();
  const matches = alertRecords.filter((item) => !text ||
    [item.serverName, t('workbench.alert_' + item.type)].join(' ').toLocaleLowerCase().includes(text));
  const active = matches.filter((item) => !item.resolvedAt);
  const records = activeOnly ? active : matches;
  return <Drawer id="alerts" title={t('workbench.alerts')} icon={Bell} onClose={onClose} tools={
    <div className="sheet-tools">
      <label className="sheet-search"><Search size={15} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        aria-label={t('shell.filterAlert')} placeholder={t('shell.filterAlert')} /></label>
    </div>
  }>
    <div className="alert-content">
      <div className="seg">
        <button aria-pressed={activeOnly} className={activeOnly ? 'on' : ''} onClick={() => setSection('active')}>{t('workbench.active')} {active.length}</button>
        <button aria-pressed={section === 'all'} className={section === 'all' ? 'on' : ''} onClick={() => setSection('all')}>{t('workbench.allAlerts')} {matches.length}</button>
        {!demo && <button aria-pressed={section === 'delivery'} className={section === 'delivery' ? 'on' : ''} onClick={() => setSection('delivery')}>{t('deliveries.title')}</button>}
      </div>
      {section === 'delivery' && !demo ? <Suspense fallback={<p role="status">{t('research.loading')}</p>}>
        <DeliveryCenter servers={servers} query={text} /></Suspense> : <>
      <p className="dim">{t(demo ? 'workbench.demoAlerts' : 'workbench.alertSession')}</p>
      {!records.length && <div className="empty" role="status"><CheckCircle2 size={28} />{t(query ? 'workbench.noMatch' : 'workbench.noAlerts')}</div>}
      <div className="alert-list">{records.map((item) => <article className="alert-record" key={item.id}>
        {item.resolvedAt ? <CheckCircle2 size={18} /> : <CircleAlert size={18} color="var(--warn)" />}
        <div><strong>{t('workbench.alert_' + item.type)} · {item.serverName}</strong>
          <p><time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString(i18n.language)}</time> · {t(item.resolvedAt ? 'workbench.resolved' : 'workbench.active')}</p>
        </div>
        {servers.some((server) => server.id === item.serverId) && <button className="btn mini" onClick={() => { onClose(); onOpen(item.serverId); }}>{t('workbench.inspect')}</button>}
      </article>)}</div>
      </>}
    </div>
  </Drawer>;
}
