import type { Gpu, Server } from './types';

type SampleLike = { collectedAt?: number; laneTimestamps?: Partial<Record<string, number | undefined>> } & Pick<Partial<Server>, 'status' | 'name' | 'host' | 'group' | 'processes' | 'monitoring'>;
type ResourceSample = Pick<Server, 'name' | 'host' | 'group' | 'status' | 'processes' | 'gpus' | 'gpuProcessesAvailable' | 'monitoring' | 'collectedAt' | 'laneTimestamps'>;
export function gpuInterval(server: SampleLike, refreshMs: number) {
  return Math.max(refreshMs, server.monitoring?.effectiveIntervalMs || 0);
}

/** 指标在该 GPU 上可用（驱动有上报）；unavailableMetrics 中的为未知，占位 0 不算真实读数 */
export function gpuMetricAvailable(gpu: Gpu, metric: keyof Gpu | string): boolean {
  const value = gpu[metric as keyof Gpu];
  return !gpu.unavailableMetrics?.includes(String(metric)) && value != null && (typeof value !== 'number' || Number.isFinite(value));
}

export function freeGiB(gpu: Gpu): number {
  if (!gpuMetricAvailable(gpu, 'memTotal') || !gpuMetricAvailable(gpu, 'memUsed') || gpu.memTotal <= 0) return Number.NaN;
  return Math.max(0, gpu.memTotal - gpu.memUsed) / 1024;
}

/** 单 GPU 数据新鲜度：GPU 通道独立采集，按自己的 observedAt 判断（无时间戳视为新鲜） */
export function isFreshGpu(gpu: Gpu, refreshMs: number, now: number): boolean {
  if (gpu.observedAt == null) return true;
  return now - gpu.observedAt < Math.max(4000, refreshMs * 4);
}

/**
 * 样本新鲜度。
 * 指定 lane：只看该通道时间戳（GPU/系统活动不应让过期进程表“显得新鲜”）；
 * 新格式数据（有 laneTimestamps）缺该通道时间戳 → 视为该通道未上报（过期）；
 * 旧格式（无 laneTimestamps）回退整体 collectedAt。
 * 未指定 lane：新格式看 GPU 通道（主通道）门控；旧格式看 collectedAt。
 */
export function isFreshSample(
  server: SampleLike,
  demo: boolean,
  refreshMs: number,
  now: number,
  lane?: string,
): boolean {
  if (demo) return true;
  const key = lane ?? 'gpu';
  const collector = server.monitoring?.mode === 'headless' ? server.monitoring.effectiveIntervalMs || 0 : 0;
  const interval = key === 'gpu' && !collector ? gpuInterval(server, refreshMs) : refreshMs;
  const laneWindow = Math.max(8000, interval * 8, collector * 3);
  const overallWindow = Math.max(45000, refreshMs * 12);
  const health = server.monitoring?.laneHealth as Record<string, { healthy?: boolean }> | undefined;
  if (health?.[key]?.healthy === false || health?.legacy?.healthy === false) return false;
  if (server.laneTimestamps) {
    const at = server.laneTimestamps[key];
    return at != null && now - at < laneWindow;
  }
  return !!server.collectedAt && now - server.collectedAt < overallWindow;
}

export function gpuOwners(server: Pick<Server, 'gpuProcessesAvailable' | 'processes'>, gpu: Gpu) {
  if (server.gpuProcessesAvailable === false) return ['?'];
  return [...new Set(gpu.procs.map((p) => p.user || server.processes.find((item) => item.pid === p.pid)?.user || '?'))];
}

export function matchingGpus(
  server: ResourceSample,
  minGiB: number,
  model: string,
  query: string,
  now = Date.now(),
  refreshMs = 2000,
  demo = false,
): Gpu[] {
  if (server.status !== 'online' || !isFreshSample(server, demo, refreshMs, now)) return [];
  const interval = gpuInterval(server, refreshMs);
  const q = query.trim().toLowerCase();
  const matchOwners = q && isFreshSample(server, demo, refreshMs, now, 'processes') && server.gpuProcessesAvailable !== false;
  return server.gpus.filter((gpu) =>
    (demo || isFreshGpu(gpu, interval, now))
    && gpu.memTotal > 0
    && gpuMetricAvailable(gpu, 'memTotal')
    && gpuMetricAvailable(gpu, 'memUsed')
    && freeGiB(gpu) >= Math.max(0, minGiB)
    && (!model || gpu.name === model)
    && (!q || [server.name, server.host, server.group, gpu.name, ...(matchOwners ? gpuOwners(server, gpu) : [])].join(' ').toLowerCase().includes(q)));
}

/** Use independent sampling clocks when a fresh GPU update carries old system or process data. */
export function displaySample(server: Server, demo: boolean, refreshMs: number, now: number) {
  const online = server.status === 'online';
  const system = online && isFreshSample(server, demo, refreshMs, now, 'system');
  const processes = online && isFreshSample(server, demo, refreshMs, now, 'processes');
  const owners = processes && server.gpuProcessesAvailable !== false;
  const interval = gpuInterval(server, refreshMs);
  const gpu = online && isFreshSample(server, demo, refreshMs, now, 'gpu');
  const gpus = server.gpus.map((g) => {
    const current = gpu && (demo || isFreshGpu(g, interval, now));
    const invalid = (field: string) => !current || !gpuMetricAvailable(g, field);
    const temp = invalid('temp') ? null : g.temp;
    const power = invalid('power') ? null : g.power;
    const fan = invalid('fan') ? null : g.fan;
    if (current && owners && temp === g.temp && power === g.power && fan === g.fan) return g;
    return { ...g, temp, power, fan, procs: owners ? g.procs : [],
      unavailableMetrics: current ? g.unavailableMetrics : ['util', 'memUsed', 'memTotal', 'temp', 'fan', 'power'] };
  });
  return { system, processes, gpu, server: { ...server, gpus, gpuProcessesAvailable: owners } };
}
