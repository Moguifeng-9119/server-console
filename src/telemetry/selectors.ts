import type { Gpu } from '../types';
import type { ServerTelemetryState } from '../types/monitoring';
import { freeGiB, gpuOwners, matchingGpus, isFreshSample } from '../resources';

export function freeGiBFromGpu(gpu: Gpu): number {
  return freeGiB(gpu);
}

export function isFreshTelemetry(
  telemetry: ServerTelemetryState,
  demo: boolean,
  refreshMs: number,
  now = Date.now(),
): boolean {
  return isFreshSample({ collectedAt: telemetry.collectedAt ?? undefined, laneTimestamps: telemetry.laneTimestamps, monitoring: telemetry.monitoring }, demo, refreshMs, now);
}

export function gpuOwnersFromTelemetry(telemetry: ServerTelemetryState, gpu: Gpu): string[] {
  return gpuOwners(telemetry, gpu);
}

export function matchingGpusFromTelemetry(
  telemetry: ServerTelemetryState,
  minGiB: number,
  model: string,
  query: string,
  serverName = '',
  serverHost = '',
  serverGroup = '',
  now = Date.now(),
  refreshMs = 2000,
): Gpu[] {
  return matchingGpus({
    ...telemetry, name: serverName, host: serverHost, group: serverGroup,
    collectedAt: telemetry.collectedAt ?? undefined,
  }, minGiB, model, query, now, refreshMs);
}
