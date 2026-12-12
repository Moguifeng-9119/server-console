import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, X, type LucideIcon } from 'lucide-react';
import { drawerMax, drawerMin, drawerWidths as widths, readPreference } from '../telemetry/preferences';
import { PaneSeparator } from './PaneSeparator';
import { useDialogFocus } from '../hooks/useDialogFocus';

type Props = {
  id: keyof typeof widths;
  icon: LucideIcon;
  title: string;
  children: ReactNode;
  onClose: () => void;
  tools?: ReactNode;
};

export function Drawer({ id, title, icon: Icon, onClose, tools, children }: Props) {
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  const transfer = id === 'transfer';
  const [expanded, setExpanded] = useState(false);
  const key = 'sc.panel.' + id + '.width';
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const changed = () => setViewport(window.innerWidth);
    window.addEventListener('resize', changed);
    return () => window.removeEventListener('resize', changed);
  }, []);
  const maximum = Math.max(1, Math.min(drawerMax, viewport - (viewport <= 650 ? 12 : 24)));
  const minimum = Math.min(maximum, drawerMin(id));
  const [width, setWidth] = useState(() => {
    const saved = Number(readPreference(key));
    return Number.isInteger(saved) && saved >= drawerMin(id) && saved <= drawerMax ? saved : widths[id];
  });
  const shownWidth = Math.min(width, maximum);
  useDialogFocus(true, panel, onClose);
  const close = t(transfer ? 'transfer.close' : 'settings.close');
  const expand = t(expanded ? 'transfer.restore' : 'transfer.fullscreen');
  const panelClass = transfer ? 'td-drawer' : id === 'alerts' ? 'alert-center' : id === 'settings' ? 'drawer settings-drawer' : 'inspector-drawer';
  return (
    <div className={'sheet-overlay ' + (transfer ? 'td-root' : 'mask')} onMouseDown={(event) => {
      if (event.target === event.currentTarget && event.button === 0) onClose();
    }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={id + '-title'} tabIndex={-1}
        className={'sheet ' + panelClass + (expanded ? ' full' : '')} style={{ width: expanded ? '100%' : shownWidth }}>
        <header className={'sheet-header' + (transfer ? ' td-header' : '')}>
          <h3 id={id + '-title'}>
            <span className="sheet-title"><Icon aria-hidden size={19} strokeWidth={1.8} /><span title={title}>{title}</span></span>
            <span className={'sheet-buttons' + (transfer ? ' td-head-btns' : '')}>
              <button className="sheet-icon" title={expand} aria-label={expand} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button className="sheet-icon" title={close} aria-label={close} onClick={onClose}><X size={17} /></button>
            </span>
          </h3>
          {tools}
        </header>
        {children}
        {!expanded && <PaneSeparator className="sheet-grip" label={t('shell.width')} storageKey={key}
          value={shownWidth} min={minimum} max={maximum} initial={widths[id]} onChange={setWidth} step={20} inverse />}
      </div>
    </div>
  );
}
