import { describe, it, expect } from 'vitest';
import { displaySample, freeGiB, matchingGpus, gpuMetricAvailable } from '../src/resources';
import type { Server } from '../src/types';

describe('GPU resource filtering', () => {
  const server = { name: 'lab', host: 'fixture', status: 'online', collectedAt: Date.now(), processes: [], gpus: [
    { index: 0, name: 'A100', memTotal: 81920, memUsed: 61440, procs: [] },
    { index: 1, name: 'A100', memTotal: 81920, memUsed: 30720, procs: [] },
  ] } as unknown as Server;
  it('uses per-card memory instead of the sum of a server', () => {
    expect(freeGiB(server.gpus[0])).toBe(20);
    expect(matchingGpus(server, 40, '', '').map((g) => g.index)).toEqual([1]);
    expect(matchingGpus(server, 60, '', '')).toHaveLength(0);
  });
  it('excludes offline servers and honors model/search filters', () => {
    expect(matchingGpus({ ...server, status: 'offline' }, 0, '', '')).toEqual([]);
    expect(matchingGpus(server, 0, 'RTX 4090', '')).toEqual([]);
    expect(matchingGpus(server, 0, '', 'LAB')).toHaveLength(2);
  });
});

it('does not display cached per-device values or stale GPU owners on a fresh lane', () => {
  const s = { status: 'online', laneTimestamps: { gpu: 20000, system: 1000, processes: 1500 }, gpus: [
    { index: 0, observedAt: 1000, temp: 50, power: 101, fan: 20, util: 1, memUsed: 1, memTotal: 100, procs: [{ pid: 5 }] },
    { index: 1, observedAt: 20000, util: 0, memUsed: 0, memTotal: 100, procs: [] },
  ] } as unknown as Server;
  const displayed = displaySample(s, false, 1000, 20200);
  expect(displayed).toMatchObject({ system: false, processes: false, gpu: true, server: { gpuProcessesAvailable: false } });
  expect(displayed.server.gpus[0]).toMatchObject({ temp: null, power: null, fan: null, procs: [] });
  expect(gpuMetricAvailable(displayed.server.gpus[0], 'util')).toBe(false);
  expect(gpuMetricAvailable(displayed.server.gpus[1], 'util')).toBe(true);
  expect(freeGiB(displayed.server.gpus[0])).toBeNaN();
  expect(s.gpus[0].procs).toHaveLength(1);
});
