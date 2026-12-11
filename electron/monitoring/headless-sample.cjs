const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { GPU_CMD, parseGpuCsv } = require('./gpu-poller.cjs');
const { SYS_CMD, parseSystem } = require('./system-collector.cjs');
const { PROC_CMD, parseProcesses } = require('./process-collector.cjs');
const { parseSystem: parseResources, SYSTEM_COMMAND } = require('../workbench.cjs');

const run = promisify(execFile);
const commands = [
  ['GPU', GPU_CMD], ['SYSTEM', SYS_CMD],
  // The collector only needs an executable name to attribute GPU occupancy.
  // Do not upload process arguments, which can contain credentials.
  ['PROCESSES', PROC_CMD.replace('etime,args', 'etime,comm')],
  ['RESOURCES', SYSTEM_COMMAND],
];
const command = commands.map(([key, cmd]) =>
  "printf '__SC_BEGIN_" + key + "__\\n'; (" + cmd + "); printf '\\n__SC_END_" + key + "_%s__\\n' \"$?\""
).join('; ');

function parseResponses(stdout) {
  const blocks = new Map();
  for (const [key] of commands) {
    const match = new RegExp('^__SC_BEGIN_' + key + '__\\r?\\n([\\s\\S]*?)\\r?\\n__SC_END_' + key + '_(\\d+)__\\r?$', 'm').exec(stdout);
    if (!match) throw new Error('Incomplete SSH monitoring response');
    if (match[2] === '0') blocks.set(key, match[1]);
  }
  const csv = blocks.get('GPU');
  const gpus = parseGpuCsv(csv);
  return { gpus: csv === undefined || csv.trim() && !gpus.length ? null : gpus, system: blocks.get('SYSTEM'),
    processText: blocks.get('PROCESSES'), resourceText: blocks.get('RESOURCES') };
}

async function collectViaSSH(server) {
  const env = { ...process.env };
  for (const key of ['SC_MONITOR_TOKEN', 'SC_MONITOR_WEBHOOK', 'SC_MONITOR_ADAPTER']) delete env[key];
  const { stdout } = await run('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', server.alias, command],
    { env, windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 });
  return parseResponses(stdout);
}

function buildSample(server, response, previous, intervalMs, at = Date.now()) {
  const gpuOK = Array.isArray(response.gpus);
  const gpus = gpuOK ? response.gpus : [];
  const sys = String(response.system || '');
  const systemOK = /^__CPU__\r?\ncpu[ \t]+\d+(?:[ \t]+\d+){3,}/m.test(sys) && /^Mem:[ \t]+[1-9]\d*[ \t]+\d+/m.test(sys);
  const { cpuSample, ...system } = parseSystem(systemOK ? sys : '', systemOK ? previous?.cpuSample : null);
  const text = response.processText || '';
  const processOK = /^__PS__\r?$/m.test(text);
  const { processes, gpuProcs } = parseProcesses(processOK ? text : '', new Map(gpus.map((g) => [g.uuid, g.index])));
  const gpuProcessesAvailable = gpuOK && processOK && /^__GPU_QUERY_OK__\r?\n__PS__\r?$/m.test(text);
  if (!gpuProcessesAvailable) for (const proc of processes) { proc.gpu = null; proc.gpuIndices = []; }
  const laneTimestamps = {}, laneHealth = {};
  for (const [key, healthy] of Object.entries({ gpu: gpuOK, system: systemOK, processes: processOK })) {
    if (healthy) laneTimestamps[key] = at;
    laneHealth[key] = { healthy, lastObservedAt: healthy ? at : previous?.snapshot.monitoring.laneHealth[key]?.lastObservedAt || null };
  }
  const resources = response.resourceText ? parseResources(response.resourceText, previous?.resources, at) : null;
  const snapshot = { ...system, id: server.id, name: server.name, status: 'online', collectedAt: at,
    gpus: gpus.map((g) => ({ ...g, procs: gpuProcessesAvailable ? gpuProcs.get(g.uuid) || [] : [] })),
    processes, gpuProcessesAvailable, laneTimestamps, monitoring: { mode: 'headless', effectiveIntervalMs: intervalMs, laneHealth } };
  return { snapshot, cpuSample, resources: resources?.platform ? resources : null };
}
module.exports = { collectViaSSH, parseResponses, buildSample };
