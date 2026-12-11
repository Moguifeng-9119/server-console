import type { MetricSeries, Run } from './schema.js';

export type ComparedRun = { run: Run; series: MetricSeries };
/** Undefined means this run has no sample at x; null preserves an observed gap. */
export function alignRuns(values: ComparedRun[], axis: 'step' | 'elapsed') {
  const series = values.slice(0, 8).map(({ run, series }) => {
    const points = new Map<number, number | null>();
    for (const point of series.points) {
      const x = axis === 'step' ? point.step : (point.at - (run.startedAt || run.createdAt)) / 1000;
      if (typeof x === 'number' && Number.isFinite(x)) points.set(x, point.missing ? null : point.value);
    }
    return points;
  });
  const x = [...new Set(series.flatMap((points) => [...points.keys()]))].sort((a, b) => a - b);
  return [x, ...series.map((points) => x.map((value) => points.get(value)))];
}
