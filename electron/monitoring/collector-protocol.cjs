const { z } = require('zod');
const { redactText } = require('../redaction.cjs');
const stamp = z.number().int().nonnegative().max(8640000000000000);
const text = z.string().max(4096);
const numeric = z.number().finite();
const index = z.number().int().nonnegative();
const pid = z.number().int().positive();
const gpuProc = z.object({ pid, name: text, memMb: numeric, user: text.optional() });
const gpu = z.object({
  index, uuid: text.optional(), name: text, util: numeric, memUsed: numeric, memTotal: numeric, temp: numeric.nullable().default(null),
  power: numeric.nullable().default(null), fan: numeric.nullable().default(null), procs: z.array(gpuProc).max(2000).default([]),
  unavailableMetrics: z.array(z.string().max(64)).max(16).default([]),
});
const proc = z.object({
  pid, name: text.optional(), user: text, cpu: numeric, mem: numeric, rssMb: numeric, state: z.string().max(1),
  started: text, command: text.transform(redactText), gpu: index.nullable(), gpuIndices: z.array(index).max(128),
});
const health = z.object({ healthy: z.boolean(), lastObservedAt: stamp.nullable() });
const lanes = z.object({ gpu: health, system: health, processes: health });
const times = z.object({ gpu: stamp.optional(), system: stamp.optional(), processes: stamp.optional() });
const resource = z.object({
  at: stamp, platform: text, capabilities: z.object({ procfs: z.boolean(), containers: z.array(text).max(16), ratesReady: z.boolean() }),
  filesystems: z.array(capacity()).max(4096), inodes: z.array(capacity()).max(4096),
  disks: z.array(z.object({ device: text, readBytes: numeric, writeBytes: numeric, busyMs: numeric, busyPercent: numeric.nullable(),
    readBytesPerSecond: numeric.nullable(), writeBytesPerSecond: numeric.nullable() })).max(4096),
  networks: z.array(z.object({ device: text, receiveBytes: numeric, transmitBytes: numeric, receiveErrors: numeric, transmitErrors: numeric,
    receiveBytesPerSecond: numeric.nullable(), transmitBytesPerSecond: numeric.nullable() })).max(2048),
});
function capacity() {
  return z.object({ device: text, mount: text, total: numeric, used: numeric, available: numeric, percent: numeric });
}
const snapshotSchema = z.object({
  id: text, status: z.enum(['online', 'offline']), collectedAt: stamp, gpus: z.array(gpu).max(256), processes: z.array(proc).max(20000),
  gpuProcessesAvailable: z.boolean(), cpuCores: numeric.default(0), cpuUsage: numeric.nullable().default(null),
  memUsed: numeric.default(0), memTotal: numeric.default(0), swapUsed: numeric.default(0), swapTotal: numeric.default(0),
  loadAvg: z.tuple([numeric, numeric, numeric]).default([0, 0, 0]), laneTimestamps: times.optional(),
  monitoring: z.object({ laneHealth: lanes }).optional(), historyStatus: z.literal('error').optional(), alertStatus: z.literal('error').optional(),
});
const state = z.enum(['disabled', 'pending', 'sending', 'retrying', 'uncertain', 'failed', 'filtered', 'cooldown', 'delivered']);
const attempt = z.object({ at: stamp, status: state, error: text.transform(redactText) });
const event = attempt.extend({
  id: z.string().regex(/^[a-zA-Z0-9.:-]{1,100}$/), type: z.enum(['rule-triggered', 'rule-recovered', 'gpu-available']),
  serverId: text, title: text.transform(redactText), body: text.transform(redactText),
  attempts: index, updated: stamp, nextAt: stamp.nullable(), history: z.array(attempt).max(20),
});
const observation = z.object({
  version: z.literal(1), serverId: text, intervalMs: z.number().int().min(5000).max(60000), generatedAt: stamp, snapshot: snapshotSchema,
  alertsManaged: z.boolean(), resources: resource.nullable(), events: z.array(event).max(20),
});
const history = z.object({
  start: stamp, end: stamp, stepMs: index.min(1000), retentionDays: index, rawHours: index,
  points: z.array(z.object({ at: stamp, value: numeric.nullable(), min: numeric.nullable(), max: numeric.nullable(), coveredMs: numeric, gap: z.boolean() })).max(1000),
  devices: z.array(z.object({ device: text, label: text, metric: text })).max(20000),
});
const usage = z.array(z.object({ user: text, totalMinutes: numeric.nonnegative() })).max(10000);
function read(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Invalid collector response');
  return result.data;
}

function readEvents(rows, source) {
 return read(z.array(event).max(200), rows).map((row) => {
    if (row.serverId !== source.remoteId) throw new Error('Collector event target changed');
    return { ...row, serverId: source.serverId, id: 'remote:' + source.serverId + ':' + row.id, channel: 'remote', retryable: false };
  });
}
function readObservation(input, source, now) {
  if (input?.snapshot?.status === 'connecting') throw new Error('The collector has not sampled this server yet');
  const { serverId, generatedAt, intervalMs, alertsManaged, snapshot, resources, events } = read(observation, input);
  if (serverId !== source.remoteId || snapshot.id !== serverId) throw new Error('Collector target mismatch');
  if (Math.abs(generatedAt - now) > 60000) throw new Error('Collector clock differs by more than one minute');
  const age = generatedAt - snapshot.collectedAt;
  if (age < -1000 || age > Math.max(30000, intervalMs * 3)) throw new Error('Collector sample expired');
  // Use the age of the sample to tolerate moderate clock differences. Never
  // refresh timestamps simply because an old observation was fetched again.
  const offset = now - generatedAt;
  if (snapshot.status === 'online') {
    if (!snapshot.laneTimestamps || !snapshot.monitoring) throw new Error('Collector sampling health missing');
    for (const key of ['gpu', 'system', 'processes']) {
      const valid = snapshot.monitoring.laneHealth[key].healthy;
      if (valid && snapshot.laneTimestamps[key] !== snapshot.collectedAt) throw new Error('Collector sampling clock invalid');
      if (valid) snapshot.laneTimestamps[key] += offset;
      else delete snapshot.laneTimestamps[key];
    }
    if (!snapshot.monitoring.laneHealth.gpu.healthy) snapshot.gpus = [];
    if (!snapshot.monitoring.laneHealth.processes.healthy) snapshot.processes = [];
  } else { snapshot.gpus = []; snapshot.processes = []; }
  const unavailable = snapshot.historyStatus === 'error' || snapshot.alertStatus === 'error';
  const local = { ...snapshot, id: source.serverId, collectedAt: snapshot.collectedAt + offset, error: '',
    monitoring: { ...snapshot.monitoring, mode: 'headless', effectiveIntervalMs: intervalMs, alertsManaged, sourceError: false, storageError: unavailable } };
  return { snapshot: local, rawTime: snapshot.collectedAt, resources: resources && { ...resources, at: resources.at + offset },
    events: readEvents(events, source), intervalMs, alertsManaged };
}
function readHistory(input, rangeMs, end) {
  const data = read(history, input);
  if (data.end - data.start !== rangeMs || end != null && end !== data.end ||
      data.points.some((p, i) => p.at < data.start || p.at > data.end || i > 0 && p.at <= data.points[i - 1].at)) throw new Error('Invalid collector timeline');
  return data;
}
module.exports = { readObservation, readEvents, readHistory, readUsage: (input) => read(usage, input) };
