import { describe, expect, it } from 'vitest';
import { displaySample, freeGiB, gpuMetricAvailable, isFreshSample, matchingGpus } from '../src/resources';
import { isFreshTelemetry, matchingGpusFromTelemetry } from '../src/telemetry/selectors';
import { createEmptyTelemetry } from '../src/types/monitoring';
import type { Gpu, Server } from '../src/types';

const now = 100000;
const gpu: Gpu = { index: 0, name: 'GPU', util: 0, memUsed: 0, memTotal: 81920, temp: 0, power: 0, fan: 0, procs: [] };
const server = { id: 'test', name: 'Test', host: 'test', status: 'online', collectedAt: now, gpus: [gpu], processes: [] } as unknown as Server;
describe('monitoring lane and metric validity', () => {
  it('never lets system or GPU activity refresh a stale process list', () => {
    const sample = { ...server, laneTimestamps: { gpu: now, system: now, processes: now - 16000 } };
    expect(isFreshSample(sample, false, 200, now)).toBe(true);
    expect(isFreshSample(sample, false, 200, now, 'processes')).toBe(false);
    expect(isFreshSample({ ...sample, laneTimestamps: { system: now } }, false, 200, now)).toBe(false);
    expect(isFreshSample(server, false, 200, now, 'processes')).toBe(true);
  });
  it('marks a lane stale immediately when its last query failed', () => {
    const sample = { ...server, laneTimestamps: { gpu: now, system: now }, monitoring: { laneHealth: { gpu: { healthy: false }, system: { healthy: true } } } };
    expect(isFreshSample(sample, false, 200, now)).toBe(false);
    expect(isFreshSample(sample, false, 200, now, 'system')).toBe(true);
  });
  it('does not offer a cached device when another device keeps reporting', () => {
    const sample = { ...server, gpus: [{ ...gpu, observedAt: now - 10001 }, { ...gpu, index: 1, observedAt: now }] };
    expect(matchingGpus(sample, 0, '', '', now).map((item) => item.index)).toEqual([1]);
  });
  it('respects adaptive GPU intervals without extending the lifetime of cached process owners', () => {
    const lag = now - 11000;
    const sample = { ...server, laneTimestamps: { gpu: lag, system: now, processes: lag },
      monitoring: { mode: 'stream', effectiveIntervalMs: 5000 },
      gpus: [{ ...gpu, observedAt: lag, procs: [{ pid: 882, user: 'labuser', name: 'train', memMb: 12 }] }] };
    const visible = displaySample(sample, false, 200, now);
    expect(visible.gpu).toBe(true);
    expect(visible.server.gpus[0].temp).toBe(0);
    expect(visible.server.gpuProcessesAvailable).toBe(false);
    expect(visible.server.gpus[0].procs).toEqual([]);
    expect(matchingGpus(sample, 0, '', '', now, 200)).toHaveLength(1);
    expect(matchingGpus(sample, 0, '', 'labuser', now, 200)).toEqual([]);
    const lookup = (processes: number) => matchingGpusFromTelemetry({
      ...createEmptyTelemetry('test'), ...sample, laneTimestamps: { ...sample.laneTimestamps, processes },
    }, 0, '', 'labuser', '', '', '', now, 200);
    expect(lookup(lag)).toEqual([]);
    expect(lookup(now)).toHaveLength(1);
  });
  it('expires headless values after three missed collector cycles', () => {
    const source = { ...server, monitoring: { mode: 'headless', effectiveIntervalMs: 10000 },
      laneTimestamps: { gpu: now, system: now, processes: now }, gpus: [{ ...gpu, observedAt: now }] };
    expect(matchingGpus(source, 0, '', '', now + 25000, 200)).toHaveLength(1);
    expect(matchingGpus(source, 0, '', '', now + 30000, 200)).toEqual([]);
    expect(displaySample(source, false, 200, now + 30000).system).toBe(false);
  });
  it('treats unavailable fallback zeroes as unknown but accepts observed zeroes', () => {
    const unknown = { ...gpu, unavailableMetrics: ['util', 'memUsed', 'temp', 'power', 'fan'] };
    expect(gpuMetricAvailable(gpu, 'util')).toBe(true);
    expect(gpuMetricAvailable(gpu, 'temp')).toBe(true);
    expect(gpuMetricAvailable(unknown, 'util')).toBe(false);
    expect(Number.isNaN(freeGiB(unknown))).toBe(true);
    expect(matchingGpus({ ...server, gpus: [unknown] }, 0, '', '', now)).toEqual([]);
  });
  it('applies the same eligibility and lane clock to external-store selectors', () => {
    const telemetry = { ...createEmptyTelemetry('test'), status: 'online' as const, collectedAt: now, laneTimestamps: { system: now, gpu: now - 10001 }, gpus: [gpu] };
    expect(isFreshTelemetry(telemetry, false, 200, now)).toBe(false);
    expect(matchingGpusFromTelemetry({ ...telemetry, gpus: [{ ...gpu, unavailableMetrics: ['memTotal'] }] }, 0, '', '', '', '', '', now)).toEqual([]);
  });
});
