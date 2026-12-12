import { useEffect, useState } from 'react';
import { FolderOpen, TriangleAlert, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';

type Warning = { file: string; locked: boolean; backup?: string; keychainLocked?: boolean };

export function StateWarnings() {
  const { t } = useTranslation();
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api?.stateWarnings) return;
    let active = true;
    void api.stateWarnings().then((value) => {
      if (active && Array.isArray(value)) setWarnings(value);
    }).catch((e) => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, []);
  if (!warnings.length && !error) return null;
  const open = async () => {
    if (!api) return;
    try {
      const result = await api.openStateFolder();
      setError(result.ok ? '' : result.error || t('backend.error'));
    } catch (e) { setError(String(e)); }
  };
  return <section className="cfg-banner state-warnings" role="alert">
    <TriangleAlert size={16} aria-hidden="true" />
    <div>
      {warnings.map((warning) => <p key={warning.file}>
        <strong>{warning.file}</strong> · {warning.locked
          ? t(warning.keychainLocked ? 'cfgBanner.keychainLocked' : 'cfgBanner.locked')
          : t('cfgBanner.original', { backup: warning.backup })}
      </p>)}
      {error && <p>{error}</p>}
    </div>
    <button type="button" className="btn" onClick={() => void open()}><FolderOpen size={15} />{t('cfgBanner.open')}</button>
    <button type="button" className="btn" aria-label={t('settings.close')} onClick={() => { setWarnings([]); setError(''); }}>
      <X size={14} aria-hidden="true" />
    </button>
  </section>;
}
