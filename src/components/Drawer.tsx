import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, X, type LucideIcon } from 'lucide-react';
import { useDialogFocus } from '../hooks/useDialogFocus';

type Props = {
  id: keyof typeof widths;
  icon: LucideIcon;
  title: string;
  children: ReactNode;
  onClose: () => void;
  tools?: ReactNode;
};

const widths = { settings: 680, alerts: 500, transfer: 860, mlflow: 740, gpuProcesses: 800, source: 540, editor: 1040, slurm: 720, queue: 640 };

export function Drawer({ id, title, icon: Icon, onClose, tools, children }: Props) {
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const transfer = id === 'transfer';
  const [expanded, setExpanded] = useState(false);
  const key = 'sc.panel.' + id + '.width';
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const changed = () => setViewport(window.innerWidth);
    window.addEventListener('resize', changed);
    return () => window.removeEventListener('resize', changed);
  }, []);
  const maximum = Math.min(1800, viewport - 24);
  const minimum = Math.min(maximum, transfer ? 520 : 380);
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return saved >= minimum && saved <= 1800 ? saved : widths[id];
  });
  const shownWidth = Math.min(width, maximum);
  const resize = (value: number, save = true) => {
    const next = Math.round(Math.max(minimum, Math.min(maximum, value)));
    setWidth(next);
    if (save) localStorage.setItem(key, String(next));
  };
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
        {!expanded && <div className="sheet-grip" role="separator" aria-label={t('shell.width')}
          aria-orientation="vertical" tabIndex={0} aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={shownWidth}
          onDoubleClick={() => resize(widths[id])}
          onKeyDown={(event) => {
            const value = { ArrowLeft: shownWidth + 20, ArrowRight: shownWidth - 20, Home: minimum, End: maximum, Enter: widths[id] }[event.key];
            if (value !== undefined) { event.preventDefault(); resize(value); }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, width: panel.current?.clientWidth || width };
          }}
          onPointerMove={(event) => {
            if (drag.current) resize(drag.current.width + drag.current.x - event.clientX, false);
          }}
          onPointerUp={(event) => {
            if (drag.current) resize(drag.current.width + drag.current.x - event.clientX);
            drag.current = null;
          }}
          onLostPointerCapture={() => { drag.current = null; }}
        />}
      </div>
    </div>
  );
}
