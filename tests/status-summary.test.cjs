import { expect, it } from 'vitest';
import { publicEvent, serverSummary } from '../electron/status-summary.cjs';
it('isolates stale or failed measurements from a connected phone summary', () => {
  const sample = { status: 'online', collectedAt: 45000, lastLane: 'gpu', laneTimestamps: { gpu: 45000, system: 1000 },
    cpuUsage: 88, memUsed: 40, memTotal: 100, gpus: [{ index: 0, util: 0, temp: 44, memUsed: 0, memTotal: 100 }] };
  const summary = () => serverSummary('A', sample, 2000, 46000);
  expect(summary()).toMatchObject({ status: 'online', cpu: null, memUsed: null, gpus: [{ util: 0, temp: 44 }] });
  sample.laneTimestamps.system = 44500;
  sample.monitoring = { laneHealth: { gpu: { healthy: false } } };
  expect(summary()).toMatchObject({ status: 'online', cpu: 88, memUsed: 40, gpus: [{ util: null, temp: null }] });
  sample.memTotal = 0; expect(summary().memUsed).toBeNull();
  expect(serverSummary('A', sample, 2000, 100000)).toMatchObject({ status: 'offline', cpu: null });
});
it('omits raw matching lines and redacts event fields from older data', () => {
  expect(publicEvent({ type: 'log-hit', title: 'A', body: 'raw text' }).body).toBe('');
  expect(JSON.stringify(publicEvent({ title: 'train --token secret', body: 'HF_TOKEN=secret' }))).not.toContain('secret');
});
