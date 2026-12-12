import { useRef, type PointerEvent } from 'react';
import { savePreference } from '../telemetry/preferences';

type Props = {
  className: string;
  label: string;
  storageKey: string;
  value: number;
  min: number;
  max: number;
  initial: number;
  onChange: (value: number) => void;
  step?: number;
  horizontal?: boolean;
  inverse?: boolean;
  percent?: boolean;
};

// Drag relative to the original pointer position, including grabs near either
// edge of a wide separator. Only the final value is written to storage.
export function PaneSeparator({ className, label, storageKey, value, min, max, initial, onChange,
  step = 5, horizontal = false, inverse = false, percent = false }: Props) {
  const drag = useRef<{ pointer: number; origin: number; start: number; factor: number } | null>(null);
  const axis = (e: PointerEvent) => horizontal ? e.clientY : e.clientX;
  const direction = inverse ? -1 : 1;
  const resize = (candidate: number, save = true) => {
    const next = Math.max(min, Math.min(max, Math.round(candidate)));
    onChange(next);
    if (save) savePreference(storageKey, String(next));
  };
  const move = (e: PointerEvent, done: boolean) => {
    const current = drag.current;
    if (!current || e.pointerId !== current.pointer) return;
    if (done) drag.current = null;
    resize(current.start + (axis(e) - current.origin) * current.factor, done);
  };
  const cancel = (event: PointerEvent) => {
    if (drag.current?.pointer !== event.pointerId) return;
    onChange(drag.current.start);
    drag.current = null;
  };
  return <div className={className} role="separator" tabIndex={0} title={label} aria-label={label}
    aria-orientation={horizontal ? 'horizontal' : 'vertical'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    aria-valuetext={percent ? value + '%' : value + ' px'}
    onKeyDown={(event) => {
      let next: number;
      if (event.key === 'Home') next = min;
      else if (event.key === 'End') next = max;
      else if (event.key === 'Enter') next = initial;
      else if (event.key === (horizontal ? 'ArrowUp' : 'ArrowLeft')) next = value - step * direction;
      else if (event.key === (horizontal ? 'ArrowDown' : 'ArrowRight')) next = value + step * direction;
      else return;
      event.preventDefault();
      resize(next);
    }}
    onDoubleClick={() => resize(initial)}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return;
      const element = event.currentTarget;
      const parent = element.closest<HTMLElement>('[data-split-container]');
      let factor = direction;
      if (percent && parent) {
        const space = horizontal ? parent.clientHeight - element.offsetHeight : parent.clientWidth - element.offsetWidth;
        if (space <= 0) return;
        factor *= 100 / space;
      }
      element.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, origin: axis(event), start: value, factor };
    }}
    onPointerMove={(event) => move(event, false)} onPointerUp={(event) => move(event, true)}
    onPointerCancel={cancel} onLostPointerCapture={cancel} />;
}
