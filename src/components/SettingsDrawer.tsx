import { useEffect, useState, useRef } from 'react';
import { api } from '../api';
import { useStore, type Density, type ThemeMode } from '../state';
import { useTranslation } from 'react-i18next';
import { Activity, Clock3, Download, Layers2, Moon, Monitor, Settings, Shield, Smartphone, Square, Sun, Workflow } from 'lucide-react';
import { alertTemperature, applyPanelMaterial, panelChoices, refreshIntervals, savePreference, thresholdLimits, type PanelMaterial } from '../telemetry/preferences';
import { Drawer } from './Drawer';
import { CredentialStatus } from './CredentialStatus';
import { LANGUAGES, changeLanguage } from '../i18n';
import type { ForwardingRule, TrustedHost } from '../types';
import type { StatusPageInfo, UpdateStatus } from '../types';

const sections = { appearance: Sun, monitoring: Activity, security: Shield, workflow: Workflow, activity: Clock3, mobile: Smartphone, updates: Download };
const themeIcons = { system: Monitor, light: Sun, dark: Moon };
const materialIcons = { system: Monitor, glass: Layers2, solid: Square };
const emptyRule = { serverId: '', localPort: '', remoteHost: '127.0.0.1', remotePort: '' };
const validPort = (text: string) => /^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535;

function MaterialPicker() {
  const { t } = useTranslation();
  const [material, setMaterial] = useState<PanelMaterial>(() => {
    const current = document.documentElement.dataset.material;
    return current === 'glass' || current === 'solid' ? current : 'system';
  });
  const labels = { system: t('settings.themeSystem'), glass: t('shell.glass'), solid: t('shell.solid') };
  function choose(mode: PanelMaterial) {
    setMaterial(mode);
    applyPanelMaterial(mode);
    savePreference('sc.opaque', panelChoices[mode]);
  }
  return (
    <div className="field panel-material">
      <span id="material-label">{t('shell.panelMaterial')}</span>
      <div className="material-picker" role="radiogroup" aria-labelledby="material-label" aria-describedby="material-hint">
        {(Object.keys(panelChoices) as PanelMaterial[]).map((mode) => {
          const Icon = materialIcons[mode];
          return <label key={mode}>
            <input type="radio" name="panel-material" value={mode} checked={material === mode} onChange={() => choose(mode)} />
            <span><Icon size={15} fill={mode === 'solid' ? 'currentColor' : 'none'} aria-hidden />{labels[mode]}</span>
          </label>;
        })}
      </div>
      <div className="note" id="material-hint" role="status">
        <span className="material-glass">{t('shell.usingGlass')}</span>
        <span className="material-solid">{t('shell.usingSolid')}</span>
        <span className="material-contrast">{t('shell.contrastSolid')}</span>
      </div>
    </div>
  );
}

export function SettingsDrawer({ onClose }: { onClose: () => void }) {
  const {
    theme,
    setTheme,
    density,
    setDensity,
    thresholds,
    setThresholds,
    refreshMs,
    setRefreshMs,
    alertsEnabled,
    setAlertsEnabled,
    tempAlert,
    setTempAlert,
    audit,
    configs,
    pushToast,
    refresh,
  } = useStore();
  const { t, i18n } = useTranslation();
  const seconds = (ms: number) => (ms / 1000).toLocaleString(i18n.language);
  const [selectedLanguage, setSelectedLanguage] = useState(i18n.language);
  const languageRequest = useRef(0);
  const languagePending = useRef(false);
  useEffect(() => {
    if (!languagePending.current) setSelectedLanguage(i18n.language);
  }, [i18n.language]);
  const [section, setSection] = useState('appearance');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [settingsReady, setSettingsReady] = useState(false);
  const action = useRef(0);
  const run = (promise: Promise<unknown> | undefined, success = t('workbench.saved')) => {
    if (!promise) { setStatus(t('state.desktopOnly')); return; }
    const id = ++action.current;
    setBusy(true); setStatus(t('shell.pending'));
    void promise.then((value) => {
      if (value === false) throw new Error(t('shell.failed'));
      if (value && typeof value === 'object' && 'ok' in value && value.ok === false) throw new Error((value as {error?: string}).error || t('shell.failed'));
      if (action.current === id) setStatus(success);
    }).catch((error) => { if (action.current === id) fail(error); }).finally(() => { if (action.current === id) setBusy(false); });
  };
  const fail = (error: unknown) => setStatus(error instanceof Error ? error.message : String(error));
  const [tofu, setTofu] = useState<boolean | null>(null);
  const [hosts, setHosts] = useState<TrustedHost[]>([]);
  const [closeAction, setCloseAction] = useState<'ask' | 'minimize' | 'exit'>('ask');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [savedWebhook, setSavedWebhook] = useState<Awaited<ReturnType<NonNullable<typeof api>['webhookGet']>> | null>(null);
  const [snippets, setSnippets] = useState<Array<{ id: string; name: string; cmd: string }>>([]);
  const [snippetsReady, setSnippetsReady] = useState(false);
  const savedSnippets = useRef(snippets);
  const savingSnippets = useRef(false);
  const closePanel = () => {
    if (savingSnippets.current) return;
    const saved = savedSnippets.current;
    const dirty = snippets.length !== saved.length || snippets.some(({ id, cmd, name }, i) =>
      id !== saved[i].id || cmd !== saved[i].cmd || name !== saved[i].name);
    if (!dirty || window.confirm(t('settings.discardSnippets'))) onClose();
  };
  const saveSnippets = () => {
    if (!api || savingSnippets.current) return;
    savingSnippets.current = true;
    run(api.snippetsSet(snippets).then((ok) => {
      if (ok) savedSnippets.current = snippets;
      return ok;
    }).finally(() => { savingSnippets.current = false; }), t('settings.snippetsSaved'));
  };
  const incompleteSnippet = snippets.some((s) => !s.name.trim() || !s.cmd.trim());
  const lockSnippets = busy || !snippetsReady;
  const [rules, setRules] = useState<ForwardingRule[]>([]);
  const [exportPass, setExportPass] = useState('');
  const [newRule, setNewRule] = useState(emptyRule);
  const invalidPort = [newRule.localPort, newRule.remotePort].some((text) => !!text && !validPort(text));
  const [statusPage, setStatusPage] = useState<StatusPageInfo | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);

  useEffect(() => {
    if (!api) return;
    const a = api;
    let live = true, eventReceived = false, rulesChanged = false;
    const report = (error: unknown) => { if (live) fail(error); };
    a.securityGet().then((o) => { if (live) setTofu(o.tofu); }).catch(report);
    a.hostKeysList().then((list) => { if (live) setHosts(list); }).catch(report);
    a.webhookGet().then((o) => { if (live) setSavedWebhook(o); }).catch(report);
    a.snippetsList().then((list) => {
      if (live) { savedSnippets.current = list; setSnippets(list); setSnippetsReady(true); }
    }).catch(report);
    const offRules = a.onForwardingsChanged((list) => {
      rulesChanged = true;
      if (live) setRules(list);
    });
    a.forwardingsList().then((list) => {
      if (live && !rulesChanged) setRules(list);
    }).catch((error) => { if (!rulesChanged) report(error); });
    a.getAppSettings().then((o) => {
      if (!live) return;
      setCloseAction(o.closeAction);
      setStatusPage(o.statusPage || null);
      setUpdateSupported(o.updateSupported !== false);
      if (typeof o.updateAutoInstall === 'boolean') setAutoInstall(o.updateAutoInstall);
      setSettingsReady(true);
    }).catch(report);
    const offStatus = a.onUpdateStatus?.((next) => { eventReceived = true; if (live) setUpdate(next); });
    a.getUpdateStatus().then((next) => { if (live && !eventReceived) setUpdate(next); }).catch((error) => { if (!eventReceived) report(error); });
    return () => { live = false; offRules?.(); offStatus?.(); };
  }, []);
  const [autoInstall, setAutoInstall] = useState(false);
  const [updateSupported, setUpdateSupported] = useState(true);
  const copyStatus = async (text: string) => { try { await navigator.clipboard.writeText(text); setStatus(t('settings.statusCopied')); } catch (error) { fail(error); } };
  const toggleStatus = (enabled: boolean) => run(api?.setStatusPage(enabled).then((next) => {
    setStatusPage(next);
    if (next.enabled !== enabled || enabled && !next.running) throw new Error(t('shell.failed'));
  }).catch(async (error) => {
    const current = await api?.getAppSettings();
    setStatusPage(current?.statusPage || null);
    throw error;
  }));
  const checkUpdates = () => run(api?.checkUpdate().then((result) => {
    if (!result.ok || !result.data) throw new Error(result.error || t('settings.updateFail'));
    const { latest, isNew } = result.data;
    const version = latest.replace(/^v/, '');
    setUpdate((previous) => ({
      ...(isNew && previous?.version === version ? previous : {}), available: isNew, version, checked: true, error: undefined,
    }));
  }), '');

  const themes: Array<[ThemeMode, string]> = [
    ['system', t('settings.themeSystem')],
    ['light', t('settings.themeLight')],
    ['dark', t('settings.themeDark')],
  ];
  const densities: Array<[Density, string]> = [
    ['compact', t('settings.densCompact')],
    ['default', t('settings.densDefault')],
    ['comfy', t('settings.densComfy')],
  ];

  return (
    <Drawer id="settings" icon={Settings} title={t('settings.title')} onClose={closePanel}>
      <div className="settings-body">
        <div className="settings-tabs" role="group" aria-label={t('settings.title')}>
          {Object.entries(sections).map(([key, Icon]) => <button aria-pressed={section === key} aria-controls={section === key ? 'settings-' + key : undefined} id={'settings-tab-' + key} className={section === key ? 'on' : ''} key={key}
            onClick={() => { setSection(key); if (!busy) setStatus(''); }}><Icon size={16} aria-hidden />{t('workbench.section_' + key)}</button>)}
        </div>
        <div className="settings-scroll" key={section}>
        {status && <div className="inline-status" role="status">{status}</div>}

        {section === 'appearance' && <section className="settings-pane" id="settings-appearance" aria-labelledby="settings-tab-appearance">
        <div className="field">
          <span id="theme-label">{t('settings.theme')}</span>
          <div className="seg" role="group" aria-labelledby="theme-label">
            {themes.map(([v, l]) => {
              const Icon = themeIcons[v];
              return <button key={v} aria-pressed={theme === v} className={theme === v ? 'on' : ''} onClick={() => setTheme(v)}>
                <Icon size={15} aria-hidden />{l}
              </button>;
            })}
          </div>
        </div>

        <MaterialPicker />

        <div className="field">
          <label htmlFor="settings-language">{t('settings.language')}</label>
          <select id="settings-language" className="mini" value={selectedLanguage} onChange={(e) => {
            const code = e.target.value;
            const request = ++languageRequest.current;
            languagePending.current = true;
            setSelectedLanguage(code);
            void changeLanguage(code).then(() => {
              if (request !== languageRequest.current) return;
              languagePending.current = false;
              setSelectedLanguage(i18n.language);
            }).catch((error: unknown) => {
              if (request !== languageRequest.current) return;
              languagePending.current = false;
              setSelectedLanguage(i18n.language);
              fail(error);
            });
          }}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.name}</option>
            ))}
          </select>
        </div>

        <div className="field">
          <span id="density-label">{t('settings.density')}</span>
          <div className="seg" role="group" aria-labelledby="density-label">
            {densities.map(([v, l]) => (
              <button key={v} aria-pressed={density === v} className={density === v ? 'on' : ''} onClick={() => setDensity(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="settings-close-action">{t('settings.closeAction')}</label>
          <select
            id="settings-close-action" className="mini"
            value={closeAction} disabled={!settingsReady || busy}
            onChange={(e) => {
              const v = e.target.value as 'ask' | 'minimize' | 'exit';
              run(api?.setAppSettings({ closeAction: v }).then((ok) => { if (ok) setCloseAction(v); return ok; }));
            }}
          >
            <option value="ask">{t('settings.caAsk')}</option>
            <option value="minimize">{t('settings.caMinimize')}</option>
            <option value="exit">{t('settings.caExit')}</option>
          </select>
        </div>
        </section>}
        {section === 'monitoring' && <section className="settings-pane" id="settings-monitoring" aria-labelledby="settings-tab-monitoring">
        <div className="field">
          <label htmlFor="monitor-interval">{t('settings.refresh', { s: seconds(refreshMs) })}</label>
          <select className="mini" id="monitor-interval" value={refreshMs} onChange={(e) => setRefreshMs(Number(e.target.value))}>
            {refreshIntervals.map((v) => (
              <option key={v} value={v}>
                {t('settings.secOption', { s: seconds(v) })}
              </option>
            ))}
          </select>
        </div>

        <div className="field threshold-control" role="group" aria-labelledby="monitor-thresholds">
          <strong id="monitor-thresholds">{t('settings.thresholds')}</strong>
          {(['warn', 'high', 'crit'] as const).map((key) => {
            const min = key === 'warn' ? thresholdLimits.min : thresholds[key === 'high' ? 'warn' : 'high'] + 1;
            const max = key === 'crit' ? thresholdLimits.max : thresholds[key === 'high' ? 'crit' : 'high'] - 1;
            const id = 'monitor-' + key;
            return <div className="threshold-row" key={key}>
              <label htmlFor={id} style={{ color: 'var(--' + key + ')' }}>{t('settings.level_' + key)}</label>
              <input id={id} type="range" min={min} max={max} value={thresholds[key]} aria-valuetext={thresholds[key] + '%'}
                onChange={(e) => setThresholds({ ...thresholds, [key]: e.target.valueAsNumber })} />
              <output className="num" htmlFor={id}>{thresholds[key]}%</output>
            </div>;
          })}
          <p className="note">{t('settings.thresholdHint')}</p>
        </div>

        <div className="field">
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={alertsEnabled} onChange={(e) => setAlertsEnabled(e.target.checked)} />
            {t('settings.alertsEnabled')}
          </label>
        </div>

        <div className="field">
          <label htmlFor="monitor-temperature">{t('settings.tempAlert', { v: tempAlert })}</label>
          <div className="row">
            <input
              type="range"
              min={alertTemperature.min}
              max={alertTemperature.max}
              id="monitor-temperature" aria-describedby="temperature-note" value={tempAlert}
              style={{ flex: 1 }}
              onChange={(e) => setTempAlert(Number(e.target.value))}
            />
            <b className="num" style={{ width: 46, textAlign: 'right' }}>
              {tempAlert}°C
            </b>
          </div>
          <div className="note" id="temperature-note">{t('settings.tempAlertNote')}</div>
        </div>

        <div className="field">
          <label>{t('settings.webhook')}</label>
          <div className="row" style={{ gap: 6 }}>
            <input
              className="mini mono" type="password" autoComplete="new-password"
              style={{ flex: 1 }}
              aria-label={t('settings.webhook')} value={webhookUrl} disabled={savedWebhook === null}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={savedWebhook?.endpoint || t('settings.webhookPh')}
            />
            <button
              className="btn"
              disabled={busy || savedWebhook === null || !webhookUrl.trim()}
              onClick={() => run(api?.webhookSet({ url: webhookUrl.trim() }).then(async (ok) => {
                if (ok && api) { setSavedWebhook(await api.webhookGet()); setWebhookUrl(''); }
                return ok;
              }))}
            >
              {t('workbench.save')}
            </button>
            <button
              className="btn"
              disabled={busy || !savedWebhook?.configured || !!webhookUrl.trim()}
              title={t(!webhookUrl.trim() ? 'settings.webhookTest' : 'shell.saveFirst')}
              onClick={() => run(api?.webhookSend({ title: 'ServerConsole', body: t('workbench.testAlert') }).then((result) => {
                if (!result.ok || !result.data) throw new Error(result.error || t('features.notificationNotDelivered'));
              }), t('features.notificationSent'))}
            >
              {t('settings.webhookTest')}
            </button>
            {(savedWebhook?.configured || savedWebhook?.locked) && <button className="btn" disabled={busy} onClick={() => run(api?.webhookSet({ url: '' }).then(async (ok) => {
              if (ok && api) { setSavedWebhook(await api.webhookGet()); setWebhookUrl(''); }
              return ok;
            }))}>{t('deliveries.clear')}</button>}
          </div>
          {savedWebhook?.sessionOnly && <small className="dim">{t('deliveries.sessionOnly')}</small>}
          {savedWebhook?.locked && <small role="alert">{t('deliveries.locked')}</small>}
        </div>

        </section>}
        {section === 'security' && <section className="settings-pane" id="settings-security" aria-labelledby="settings-tab-security">
        <div className="field">
          <label>{t('settings.security')}</label><CredentialStatus />
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={tofu ?? false}
              disabled={!api || tofu == null || busy}
              onChange={(e) => run(api?.securitySet({ tofu: e.target.checked }).then((o) => setTofu(o.tofu)))}
            />
            {t('settings.tofu')}
          </label>
          <div className="note" style={{ marginTop: 4 }}>
            {t('settings.tofuNote')}
          </div>
          {hosts.length > 0 && (
            <div className="audit" style={{ marginTop: 8 }}>
              <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
                {t('settings.trustedHosts')}
              </div>
              {hosts.map((h) => (
                <div className="e" key={h.keyId} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="mono">
                    {h.host}:{h.port}
                  </span>
                  <span
                    className="mono faint ellipsis"
                    style={{ flex: 1 }}
                    title={`${h.type} · ${h.fp}`}
                  >
                    {h.fp}
                  </span>
                  <button
                    className="btn mini"
                    disabled={!api || busy}
                    onClick={() => {
                      const a = api;
                      if (!a) return;
                      run(a.hostKeysRemove(h.keyId).then(async (removed) => {
                        setHosts(await a.hostKeysList());
                        return removed;
                      }));
                    }}
                  >
                    {t('settings.remove')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        </section>}
        {section === 'workflow' && <section className="settings-pane" id="settings-workflow" aria-labelledby="settings-tab-workflow">
        <div className="field snippet-editor">
          <label>{t('settings.snippets')}</label>
          {snippets.map((sn, i) => (
            <div className="snippet-fields" key={sn.id}>
              <input
                className="mini"
                aria-label={t('settings.snippetName') + ' ' + (i + 1)} disabled={lockSnippets}
                value={sn.name}
                placeholder={t('settings.snippetName')}
                onChange={(e) =>
                  setSnippets((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                }
              />
              <input
                className="mini mono"
                aria-label={t('settings.snippetCmd') + ' ' + (i + 1)} disabled={lockSnippets}
                value={sn.cmd}
                placeholder={t('settings.snippetCmd')}
                onChange={(e) =>
                  setSnippets((prev) => prev.map((x, j) => (j === i ? { ...x, cmd: e.target.value } : x)))
                }
              />
              <button className="btn mini danger" disabled={lockSnippets} aria-label={t('settings.del') + ' ' + (sn.name || (i + 1))} onClick={() => setSnippets((prev) => prev.filter((_, j) => j !== i))}>
                {t('settings.del')}
              </button>
            </div>
          ))}
          {incompleteSnippet && <div className="note" role="status">{t('settings.incompleteSnippet')}</div>}
          <div className="workflow-actions">
            <button
              className="btn mini"
              disabled={lockSnippets}
              onClick={() => setSnippets((prev) => [...prev, { id: `sn_${Date.now().toString(36)}`, name: '', cmd: '' }])}
            >
              {t('settings.addSnippet')}
            </button>
            <button
              className="btn mini primary"
              disabled={lockSnippets || incompleteSnippet}
              onClick={saveSnippets}
            >
              {t('settings.saveSnippets')}
            </button>
          </div>
        </div>

        <div className="field">
          <label>{t('settings.portForward')}</label>
          {rules.map((r) => {
            const srv = configs.find((c) => c.id === r.serverId);
            const running = r.status === 'starting' || r.status === 'listening';
            const statusLabel = r.status === 'starting' ? t('settings.fwStarting') : r.status === 'listening' ? t('settings.fwListening')
              : r.status === 'error' ? t('settings.fwError') : t('settings.fwStopped');
            return (
              <div className="forward-row" key={r.id}>
                <span className="mono forward-target">:{r.localPort} → {r.remoteHost}:{r.remotePort} <span className="dim">@{srv?.name || r.serverId}</span></span>
                <span className={'forward-status ' + r.status}>{statusLabel}</span>
                {!running && <button className="btn mini" disabled={busy} onClick={() => run(api?.forwardingsStart(r.id))}>
                  {t('settings.fwStart')}
                </button>}
                {(running || r.enabled) && <button className="btn mini" onClick={() => run(api?.forwardingsStop(r.id))}>
                  {t('settings.fwStop')}
                </button>}
                <button className="btn mini danger" disabled={busy && !running} onClick={() => run(api?.forwardingsRemove(r.id))}>
                  {t('settings.fwDel')}
                </button>
                {r.error && <div role="alert" className="forward-error">{r.error}</div>}
                {r.enabled && r.status === 'error' && <div className="note">{t('settings.fwRetry')}</div>}
              </div>
            );
          })}
          <div className="forward-form">
            <label>{t('settings.fwServer')}
              <select className="mini" disabled={busy} value={newRule.serverId} onChange={(e) => setNewRule((p) => ({ ...p, serverId: e.target.value }))}>
                <option value="">—</option>
                {configs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label>{t('settings.fwLocalPort')}
              <input className="mini num" inputMode="numeric" disabled={busy} value={newRule.localPort}
                aria-invalid={!!newRule.localPort && !validPort(newRule.localPort)}
                onChange={(e) => setNewRule((p) => ({ ...p, localPort: e.target.value }))} />
            </label>
            <label>{t('settings.fwRemoteHost')}
              <input className="mini mono" disabled={busy} value={newRule.remoteHost} placeholder="127.0.0.1"
                onChange={(e) => setNewRule((p) => ({ ...p, remoteHost: e.target.value }))} />
            </label>
            <label>{t('settings.fwRemotePort')}
              <input className="mini num" inputMode="numeric" disabled={busy} value={newRule.remotePort}
                aria-invalid={!!newRule.remotePort && !validPort(newRule.remotePort)}
                onChange={(e) => setNewRule((p) => ({ ...p, remotePort: e.target.value }))} />
            </label>
          </div>
          <div className="workflow-actions">
            {invalidPort && <div className="forward-error" role="alert">{t('backend.portInvalid')}</div>}
            <button
              className="btn mini primary"
              disabled={!api || busy || !newRule.serverId || !newRule.localPort || !newRule.remotePort || invalidPort}
              onClick={() => run(api?.forwardingsUpsert({
                serverId: newRule.serverId,
                localPort: Number(newRule.localPort),
                remoteHost: newRule.remoteHost.trim() || '127.0.0.1',
                remotePort: Number(newRule.remotePort),
                enabled: true,
              }).then((result) => {
                if (!result.ok) throw new Error(result.error || t('settings.fwAddFail'));
                setNewRule(emptyRule);
              }))}
            >
              {t('settings.fwAdd')}
            </button>
          </div>
        </div>

        </section>}
        {section === 'activity' && <section className="settings-pane" id="settings-activity" aria-labelledby="settings-tab-activity">
        <div className="field">
          <label>{t('settings.audit')}</label>
          <div className="audit">
            {audit.length === 0 && <div className="faint">{t('settings.auditEmpty')}</div>}
            {audit.map((e) => (
              <div className="e" key={e.id}>
                {e.time} · {e.server} · {e.action} · {e.target}
              </div>
            ))}
          </div>
        </div>

        <div className="field">
          <label>{t('settings.help')}</label>
          <div className="help-list">
            <div className="e"><b>{t('settings.helpDblClick')}</b><span>{t('settings.helpDblClickV')}</span></div>
            <div className="e"><b>{t('settings.helpCtrlClick')}</b><span>{t('settings.helpCtrlClickV')}</span></div>
            <div className="e"><b>{t('settings.helpCtrlA')}</b><span>{t('settings.helpCtrlAV')}</span></div>
            <div className="e"><b>{t('settings.helpRightClick')}</b><span>{t('settings.helpRightClickV')}</span></div>
            <div className="e"><b>{t('settings.helpDrag')}</b><span>{t('settings.helpDragV')}</span></div>
            <div className="e"><b>{t('settings.helpEsc')}</b><span>{t('settings.helpEscV')}</span></div>
          </div>
        </div>

        <div className="field">
          <label>{t('settings.about')}</label>
          <div className="body" style={{ color: 'var(--text-dim)' }}>
            <b>ServerConsole</b> <span className="num">v{__APP_VERSION__}</span> · {t('settings.aboutDesc')}
            <div className="row" style={{ marginTop: 6, gap: 12 }}>
              <a className="link" href="https://github.com/Moguifeng-9119/server-console" target="_blank" rel="noreferrer">{t('workbench.repository')}</a>
              <a className="link" href="https://github.com/Moguifeng-9119/server-console/issues" target="_blank" rel="noreferrer">{t('workbench.feedback')}</a>
              <button
                className="link"
                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit' }}
                onClick={() =>
                  api?.checkUpdate().then((r) => {
                    if (r?.ok && r.data?.isNew) pushToast({ level: 'info', title: t('settings.newVersion', { v: r.data.latest || '' }), detail: t('settings.openingRelease') });
                    else if (r?.ok) pushToast({ level: 'info', title: t('settings.upToDate', { v: r.data?.current || '' }) });
                    else pushToast({ level: 'error', title: t('settings.updateFail'), detail: r?.error });
                    if (r?.ok && r.data?.isNew && r.data.url) window.open(r.data.url, '_blank');
                  }).catch(fail)
                }
              >
                {t('settings.checkUpdate')}
              </button>
            </div>
            <div className="row" style={{ marginTop: 8, gap: 6 }}>
              <input
                className="mini"
                style={{ flex: 1 }}
                type="password"
                placeholder={t('settings.exportPassPh')}
                aria-label={t('settings.exportPassPh')} value={exportPass}
                onChange={(e) => setExportPass(e.target.value)}
              />
              <button
                className="btn mini"
                disabled={!api || !exportPass}
                onClick={() =>
                  api?.configExport(exportPass).then((r) => {
                    if (r?.ok && r.data) setStatus(t('settings.exportedTo') + ': ' + r.data);
                    else if (r && !r.ok) setStatus(r.error || t('settings.exportFail')); else setStatus('');
                  }).catch(fail)
                }
              >
                {t('settings.export')}
              </button>
              <button
                className="btn mini"
                disabled={!exportPass}
                onClick={() =>
                  api?.configImport(exportPass).then((r) => {
                    if (r?.ok && Number(r.data) >= 0) {
                      setStatus(t('settings.importedN', {n: r.data}));
                      void refresh().catch(fail);
                    } else if (r && !r.ok) setStatus(r.error || t('settings.importFail'));
                  }).catch(fail)
                }
              >
                {t('settings.import')}
              </button>
            </div>
          </div>
        </div>

        </section>}
        {section === 'mobile' && <section className="settings-pane" id="settings-mobile" aria-labelledby="settings-tab-mobile">
        <div className="field">
          <label>{t('settings.statusTitle')}</label>
          <div className="seg" role="group" aria-label={t('settings.statusTitle')}>
            <button disabled={!settingsReady || busy} aria-pressed={!!statusPage?.enabled} className={statusPage?.enabled ? 'on' : ''} onClick={() => toggleStatus(true)}>{t('settings.statusOn')}</button>
            <button disabled={!settingsReady || busy} aria-pressed={!statusPage?.enabled} className={!statusPage?.enabled ? 'on' : ''} onClick={() => toggleStatus(false)}>{t('settings.statusOff')}</button>
          </div>
          <div className="note" style={{ marginTop: 4 }}>{t('settings.statusDesc')}</div>
          {statusPage?.running && <>
            <div style={{ marginTop: 8, fontSize: 12 }}>{t('settings.statusUrl')}:</div>
            {(statusPage.urls || []).map((u: string) => (
              <div className="row" style={{ gap: 6, marginTop: 4 }} key={u}>
                <input className="mono" readOnly value={u} style={{ flex: 1 }} onFocus={(e) => e.target.select()} />
                <button className="btn mini" onClick={() => void copyStatus(u)}>{t('settings.statusCopy')}</button>
              </div>
            ))}
            <div style={{ marginTop: 6, fontSize: 12 }}>{t('settings.statusLocalUrl')}: <span className="mono">{statusPage.url}</span></div>
            <div className="row" style={{ gap: 6, marginTop: 4, alignItems: 'center' }}>
              <span style={{ fontSize: 12 }}>{t('settings.statusToken')}:</span>
              <span className="mono faint ellipsis" style={{ flex: 1 }} title={statusPage.token}>{statusPage.token.slice(0, 8)}…</span>
              <button className="btn mini" onClick={() => void copyStatus(statusPage.token)}>{t('settings.statusCopy')}</button>
            </div>
            <div className="note" style={{ marginTop: 6 }}>{t('settings.statusPrivacy')}</div>
          </>}
        </div>
        </section>}
        {section === 'updates' && <section className="settings-pane" id="settings-updates" aria-labelledby="settings-tab-updates">
        <div className="field">
          <label>{t('settings.updateSectionTitle')}</label>
          {update?.available && (
            <div className="note" style={{ color: 'var(--accent)', marginBottom: 6 }}>
              {t('settings.updateVersion', { version: update.version || '' })}
              {update.downloading ? ' ' + t('settings.updateDownloading', { percent: update.percent || 0 }) : ''}
            </div>
          )}
          {update && !update.available && update.checked && <div className="note" style={{ marginBottom: 6 }}>{t('settings.updateUpToDate')}</div>}
          {update?.error && <div role="alert" className="note" style={{ color: 'var(--warn)', marginBottom: 6 }}>{update.error}</div>}
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button className="btn mini" disabled={!api || busy} onClick={checkUpdates}>{t('settings.updateNow')}</button>
            {updateSupported && update?.available && !update.downloaded && <button className="btn mini" disabled={!api || busy || update.downloading} onClick={() => run(api?.updateDownload(), '')}>{t('settings.updateDownload')}</button>}
            {update?.available && <button className="btn mini" disabled={busy} onClick={() => run(api?.updateInstall(), '')}>{update.downloaded && updateSupported ? t('shell.installNow') : t('settings.updateOpenPage')}</button>}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
            <input type="checkbox" checked={autoInstall} disabled={!settingsReady || busy || !updateSupported} onChange={(e) => {
              const next = e.target.checked;
              run(api?.setUpdateAutoInstall(next).then((value) => { setAutoInstall(value); return value === next; }));
            }} />
            {t('settings.updateAutoTitle')}
          </label>
          <div className="note" style={{ marginTop: 4 }}>{updateSupported ? t('settings.updateAutoDesc') : t('settings.manualUpdateMac')}</div>
        </div>
        </section>}
        </div>
      </div>
    </Drawer>
  );
}
