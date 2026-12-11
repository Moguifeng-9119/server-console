import { useEffect, useState } from 'react';

function readChartStyle() {
  const root = getComputedStyle(document.documentElement);
  const token = (key: string) => root.getPropertyValue(key).trim();
  const grid = { stroke: token('--border') };
  return {
    ink: token('--text'),
    muted: token('--text-faint'),
    axes: [{ stroke: token('--text-dim'), grid }, { stroke: token('--text-dim'), grid, size: 70 }],
  };
}

export function useChartStyle() {
  const [style, setStyle] = useState(readChartStyle);
  useEffect(() => {
    const observer = new MutationObserver(() => setStyle(readChartStyle()));
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return style;
}
