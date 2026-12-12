import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHeadlessMonitor } from '../scripts/headless-monitor.cjs';
import { createFakeSshd } from '../scripts/fake-sshd.cjs';
import { Connection } from '../electron/ssh.cjs';
import { MonitoringSources } from '../electron/monitoring/sources.cjs';
import { parseResponses, buildSample } from '../electron/monitoring/headless-sample.cjs';
import { readObservation } from '../electron/monitoring/collector-protocol.cjs';
import { WorkbenchManager } from '../electron/workbench.cjs';

const clean = [];
afterEach(async () => { for (const fn of clean.splice(0).reverse()) await fn(); });
function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-collector-'));
  clean.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const host = { id: 'gpu', name: 'Training', alias: 'trusted' };
const token = 'sample'.repeat(8);
const credentials = { encrypt: () => 'enc:stored', decrypt: () => token, encryptionAvailable: () => true };
const input = { mode: 'headless', serverId: 's1', gatewayId: 'g', port: 9187, remoteId: host.id, token };
const hardware = {
  gpus: [{ index: 0, name: 'GPU Model', uuid: 'GPU-1', memUsed: 1024, memTotal: 4096, util: 45, temp: 81, procs: [] }],
  system: '1.0 0.2 0.5\n4\nMem: 2147483648 1073741824\n__CPU__\ncpu 1 0 1 8',
  processText: 'GPU-1,32,384\n__GPU_QUERY_OK__\n__PS__\n32 alice 2 3 1024 S 10:22 python',
  resourceText: '__SC_OS__\nLinux\n__SC_DF__\nFilesystem 1K-blocks Used Available Use% Mounted on\n/dev/data 100000 10000 90000 10% /data',
};
function serverList() {
  return [{ id: 's1', host: 'trainer', name: 'Host', username: 'lab' }, { id: 'g', name: 'Hub', host: 'collector', username: 'me' }];
}
function response() {
  return { version: 1, intervalMs: 10000, generatedAt: Date.now(), serverId: 'gpu',
    ...buildSample(host, hardware, null, 10000), alertsManaged: false, events: [] };
}
function adapter(overrides = {}) {
  const servers = serverList(), onSample = vi.fn(), onChange = vi.fn(), directory = temporary();
  const settings = { directory, getServers: () => servers, getConnection: async () => ({}), credentials, onSample, onChange, request: vi.fn(async () => response()), ...overrides };
  const sources = new MonitoringSources(settings).init();
  clean.push(() => sources.close());
  return { sources, settings, servers, onChange, onSample, directory };
}
async function serve(config, other = {}) {
  const monitor = await createHeadlessMonitor({ config: { port: 0, servers: [host], ...config },
    directory: temporary(), token, collect: async () => hardware, ...other });
  clean.push(() => monitor.close());
  await vi.waitFor(() => expect(monitor.snapshots.has(host.id)).toBe(true));
  return monitor;
}

describe('single active monitoring source', () => {
  it('keeps the encrypted token across a key store outage and rejects a replacement until unlocked', async () => {
    const settings = { ...credentials, beforeEncrypt: vi.fn(async () => {}) };
    const { sources, directory } = adapter({ credentials: settings });
    const file = path.join(directory, 'monitoring-sources.json');
    await sources.save(input);
    settings.encrypt = () => ''; settings.encryptionAvailable = () => false;
    await sources.save({ ...input, token: '' });
    await expect(sources.save({ ...input, token: 'new123'.repeat(8) })).rejects.toThrow(/Unlock/);
    expect(settings.beforeEncrypt).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).sources[0].sealed).toBe('enc:stored');
  });
  it('tunnels a real read-only API over ssh2, queries the selected time window, imports alerts once and restores direct SSH', async () => {
    const deliver = vi.fn(async () => ({ delivered: true }));
    const monitor = await serve({ rules: [{ id: 'hot', serverId: host.id, metric: 'temperature', threshold: 80, recovery: 70, durationSeconds: 0 }] },
      { endpoint: { url: 'https://example.invalid/webhook', adapter: 'feishu' }, deliver });
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce(), { timeout: 5000 });
    const port = monitor.server.address().port;
    const login = { username: 'test', password: 'fixture' };
    const daemon = await createFakeSshd({ port: 0, tcpPorts: [port], credentials: login, allowShell: false });
    clean.push(() => new Promise((resolve) => daemon.close(resolve)));
    const connection = new Connection({ id: 'fixture', host: '127.0.0.1', port: daemon.address().port, authType: 'password', ...login });
    clean.push(() => connection.close());
    const { sources, settings, onSample } = adapter({ request: undefined, getConnection: async () => connection });
    await expect(sources.save({ ...input, port, token: 'b'.repeat(40) })).rejects.toThrow(/401/);
    expect(sources.uses('s1')).toBe(false);
    const saved = await sources.save({ ...input, port });
    expect(saved).toMatchObject({ mode: 'headless', serverId: 's1', alertsManaged: true, configured: true });
    expect(JSON.stringify(saved)).not.toContain(token);
    expect(sources.has('s1') && sources.has('g')).toBe(true);
    expect(sources.uses('g')).toBe(false);
    expect(onSample.mock.calls[0][0]).toMatchObject({ id: 's1', status: 'online', memTotal: 2, gpuProcessesAvailable: true,
      gpus: [{ util: 45, procs: [{ user: 'alice' }] }], monitoring: { mode: 'headless', alertsManaged: true } });
    const local = vi.fn(async () => ({ points: [] }));
    const end = Date.now();
    const series = await sources.history({ serverId: 's1', device: 'gpu:GPU-1', metric: 'util', end, rangeMs: 3600000 }, local);
    expect(series.end).toBe(end); expect(series.points.some((p) => p.value === 45)).toBe(true);
    const disk = await sources.history({ serverId: 's1', device: 'mount:/data', metric: 'diskUsedPercent', end, rangeMs: 3600000 }, local);
    expect(disk.points.some((p) => p.value === 10)).toBe(true);
    expect(sources.resources('s1').platform).toBe('Linux');
    await sources.poll(sources.sources.get('s1'));
    expect(onSample).toHaveBeenCalledOnce();
    const remote = await sources.events('s1');
    expect(remote).toHaveLength(1);
    expect(remote[0]).toMatchObject({ status: 'delivered', type: 'rule-triggered', serverId: 's1', channel: 'remote', retryable: false });
    expect(sources.deliveries().map((event) => event.id)).toEqual(remote.map((event) => event.id));
    const manager = new WorkbenchManager({ directory: temporary(), getServers: settings.getServers, getConnection: () => null });
    await manager.request({ operation: 'ruleSave', serverId: 's1', metric: 'temperature', threshold: 50, recovery: 40, durationSeconds: 0 });
    manager.consumeSnapshot(onSample.mock.calls[0][0]); expect(manager.data.events).toEqual([]);
    expect(local).not.toHaveBeenCalled();
    expect((await sources.save({ serverId: 's1', mode: 'ssh' })).mode).toBe('ssh');
    await sources.history({ serverId: 's1', rangeMs: 3600000 }, local);
    expect(local).toHaveBeenCalledOnce(); expect(sources.has('g')).toBe(false);
  }, 20000);
  it('keeps a damaged configuration intact and pauses hosts until each is reconfigured', async () => {
    const directory = temporary(), onError = vi.fn(), getConnection = vi.fn();
    const file = path.join(directory, 'monitoring-sources.json');
    fs.writeFileSync(file, '{"version":1,"sources":[{"serverId":"g","unresolved":true},');
    const original = fs.readFileSync(file);
    const { sources, onSample, settings } = adapter({ directory, onError, getConnection });
    expect(onError).toHaveBeenCalledOnce();
    expect([...sources.sources.keys()]).toEqual(['s1', 'g']);
    await sources.poll(sources.sources.get('s1'));
    expect(onSample).toHaveBeenCalledWith(expect.objectContaining({ monitoring: expect.objectContaining({ sourceError: true }) }), null);
    expect(getConnection).not.toHaveBeenCalled();
    expect(fs.readFileSync(file)).toEqual(original);
    expect(sources.info('s1').unresolved).toBe(true);
    await sources.save({ serverId: 's1', mode: 'ssh' });
    const backup = fs.readdirSync(directory).find((f) => f.includes('.unreadable-'));
    expect(fs.readFileSync(path.join(directory, backup))).toEqual(original);
    const next = new MonitoringSources(settings).init(); clean.push(() => next.close());
    expect(next.uses('s1')).toBe(false);
    expect(next.info('g').unresolved).toBe(true);
  });
  it('persists sealed credentials and rejects a different target, port, gateway or host binding', async () => {
    const { sources, settings, servers } = adapter();
    await sources.save(input);
    expect(fs.readFileSync(sources.file, 'utf8')).not.toContain(token);
    const next = new MonitoringSources(settings).init();
    clean.push(() => next.close());
    await next.save({ ...input, token: '' });
    await expect(next.save({ ...input, token: '', remoteId: 'elsewhere' })).rejects.toThrow(/token/);
    await expect(next.save({ ...input, token: '', port: 1735 })).rejects.toThrow(/token/);
    await expect(next.save({ ...input, token: '', gatewayId: 's1' })).rejects.toThrow(/token/);
    await expect(next.save({ ...input, serverId: 'g' })).rejects.toThrow(/another/);
    servers[1].host = 'changed';
    const count = settings.request.mock.calls.length;
    await expect(next.history({ serverId: 's1' })).rejects.toThrow(/changed/);
    expect(settings.request).toHaveBeenCalledTimes(count);
    expect(next.info('s1').configured).toBe(false);
  });
  it('does not send credentials when OS storage is unavailable after a restart', async () => {
    const unavailable = { encrypt: () => '', decrypt: () => '', encryptionAvailable: () => false };
    const { sources, settings, onSample } = adapter({ credentials: unavailable });
    expect((await sources.save(input)).sessionOnly).toBe(true);
    const next = new MonitoringSources(settings).init(); clean.push(() => next.close());
    await next.poll(next.sources.get('s1'));
    expect(settings.request).toHaveBeenCalledOnce();
    expect(onSample.mock.calls.at(-1)[0]).toMatchObject({ status: 'timeout', monitoring: { sourceError: true } });
    expect(next.info('s1')).toMatchObject({ mode: 'headless', configured: false });
  });
  it('discards in-flight observations after switching, rejects stale timeline data and never falls back silently', async () => {
    const { sources, settings, onSample } = adapter();
    await sources.save(input);
    let receive;
    settings.request.mockImplementationOnce(() => new Promise((resolve) => { receive = resolve; }));
    const pending = sources.poll(sources.sources.get('s1'));
    await vi.waitFor(() => expect(receive).toBeTypeOf('function'));
    await sources.save({ mode: 'ssh', serverId: 's1' });
    receive(response()); await pending;
    expect(onSample).toHaveBeenCalledOnce();
    await sources.save(input);
    let timeline;
    settings.request.mockImplementationOnce(() => new Promise((resolve) => { timeline = resolve; }));
    const query = sources.history({ serverId: 's1', rangeMs: 3600000 });
    await vi.waitFor(() => expect(timeline).toBeTypeOf('function'));
    await sources.save({ mode: 'ssh', serverId: 's1' });
    timeline({}); await expect(query).rejects.toThrow(/changed/);
    const stale = response(); stale.snapshot.collectedAt -= 90000;
    settings.request.mockResolvedValueOnce(stale);
    await expect(sources.save(input)).rejects.toThrow(/expired/);
    expect(() => readObservation({ ...response(), serverId: 'wrong' }, input, Date.now())).toThrow(/mismatch/);
    expect(() => readObservation({ ...response(), snapshot: {} }, input, Date.now())).toThrow(/Invalid/);
    expect(sources.uses('s1')).toBe(false);
  });
  it('preserves the old source on disk errors, supports usage totals without double-counting', async () => {
    const { sources, settings } = adapter();
    await sources.save(input);
    fs.mkdirSync(sources.file + '.tmp');
    await expect(sources.save({ serverId: 's1', mode: 'ssh' })).rejects.toThrow();
    expect(sources.info('s1').mode).toBe('headless');
    settings.request.mockResolvedValueOnce([{ user: 'alice', totalMinutes: 11 }]);
    const local = vi.fn(async () => [{ user: 'alice', totalMinutes: 9, byServer: { Hub: 9 } }]);
    expect(await sources.usage(30, local)).toEqual([{ user: 'alice', totalMinutes: 20, byServer: { Host: 11, Hub: 9 } }]);
    expect(local.mock.calls[0][0].servers.map((s) => s.id)).toEqual(['g']);
  });
  it('retains rule state across restarts, sends recovery once and never rearms an unchanged one-shot watch', async () => {
    const directory = temporary(), deliver = vi.fn(async () => ({ delivered: true }));
    const opts = { directory, deliver, endpoint: { url: 'https://example.invalid/webhook' } };
    const config = { rules: [{ id: 'hot', serverId: host.id, metric: 'temperature', threshold: 80, recovery: 65, durationSeconds: 0 }],
      watches: [{ id: 'free', serverId: host.id, minFreeGiB: 1, durationSeconds: 0 }] };
    const desktop = path.join(directory, 'workbench.json');
    const sentinel = JSON.stringify({ tasks: [{ id: 'saved', serverId: host.id, command: 'test', status: 'saved' }], events: [] });
    fs.writeFileSync(desktop, sentinel);
    const first = await serve(config, opts);
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2), { timeout: 5000 });
    await first.close();
    const second = await serve(config, opts);
    await second.poll();
    await second.close();
    expect(fs.readFileSync(desktop, 'utf8')).toBe(sentinel);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'collector-alerts.json'), 'utf8')).tasks).toEqual([]);
    expect(deliver).toHaveBeenCalledTimes(2);
    await serve(config, { ...opts, collect: async () => ({ ...hardware, gpus: [{ ...hardware.gpus[0], temp: 61 }] }) });
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(3), { timeout: 5000 });
    expect(deliver.mock.calls[2][1].event.type).toBe('rule-recovered');
  }, 20000);
  it('separates process, GPU and system exit statuses and keeps unsupported metrics unknown', () => {
    const result = parseResponses('__SC_BEGIN_GPU__\n\n__SC_END_GPU_127__\n__SC_BEGIN_SYSTEM__\n' + hardware.system + '\n__SC_END_SYSTEM_0__\n__SC_BEGIN_PROCESSES__\n__GPU_QUERY_FAILED__\n__PS__\n32 alice 2 3 1024 S 10:22 python\n__SC_END_PROCESSES_0__\n__SC_BEGIN_RESOURCES__\n\n__SC_END_RESOURCES_1__\n');
    expect(buildSample(host, result, null, 10000).snapshot).toMatchObject({
      status: 'online', gpus: [], memTotal: 2, gpuProcessesAvailable: false, processes: [{ user: 'alice', gpu: null }],
      monitoring: { laneHealth: { gpu: { healthy: false }, system: { healthy: true } } },
    });
    expect(buildSample(host, { ...hardware, system: '' }, null, 10000).snapshot.monitoring.laneHealth.system.healthy).toBe(false);
    expect(() => parseResponses('__SC_BEGIN_GPU__')).toThrow(/Incomplete/);
  });
  it('uses at most four simultaneous SSH samples and fills free slots immediately', async () => {
    const servers = Array.from({ length: 13 }, (_, i) => ({ alias: 'lab' + i }));
    const first = Promise.withResolvers(), others = Promise.withResolvers(), fifth = Promise.withResolvers();
    const history = { request: vi.fn(async () => {}), close: async () => {} };
    let active = 0, peak = 0;
    const collect = vi.fn(async ({ alias }) => {
      active++; peak = Math.max(peak, active);
      if (alias === 'lab4') fifth.resolve();
      await (alias === 'lab0' ? first : others).promise;
      active--; return hardware;
    });
    const monitor = await createHeadlessMonitor({ config: { port: 0, servers }, directory: temporary(), token, collect, history });
    clean.push(() => { first.resolve(); others.resolve(); return monitor.close(); });
    expect(collect).toHaveBeenCalledTimes(4);
    const round = monitor.poll();
    first.resolve(); await fifth.promise;
    expect(collect).toHaveBeenCalledTimes(5);
    expect(active).toBe(4);
    others.resolve(); await round;
    expect(monitor.snapshots.size).toBe(13);
    expect(history.request).toHaveBeenCalledTimes(13);
    await monitor.poll();
    expect(history.request).toHaveBeenCalledTimes(26);
    expect(peak).toBe(4);
  });
  it('settles overlapping manual polls on shutdown without starting waiting hosts', async () => {
    const servers = Array.from({ length: 5 }, (_, i) => ({ alias: 'lab' + i }));
    const gate = Promise.withResolvers(), collect = vi.fn(() => gate.promise);
    const history = { request: vi.fn(), close: vi.fn() };
    const monitor = await createHeadlessMonitor({ config: { port: 0, servers }, directory: temporary(), token, collect, history });
    const pending = [monitor.poll(), monitor.poll(), monitor.close()];
    gate.resolve(hardware);
    await Promise.all(pending);
    await monitor.poll();
    expect(collect).toHaveBeenCalledTimes(4);
    expect(history.request).not.toHaveBeenCalled();
    expect(history.close).toHaveBeenCalledOnce();
  });
});
