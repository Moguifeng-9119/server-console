import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore } from '../electron/history-store.cjs';
import { NotificationDatabase, endpointId } from '../electron/notification-db.cjs';
import { NotificationService, AlertEndpoint } from '../electron/notification-service.cjs';
import { ProductivityManager } from '../electron/productivity.cjs';
import { accepted, formatPayload, webhookUrl } from '../electron/webhook.cjs';

const clean = [];
afterEach(async () => { for (const fn of clean.splice(0).reverse()) await fn(); });
function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-notifications-'));
  clean.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const event = (id, type = 'task-finished') => ({ id, type, serverId: 'srv', title: 'Job', body: 'token=private https://example.org/private', at: Date.now() });
const options = () => ({ enabled: true, url: 'https://hooks.example.org/private', adapter: 'auto', types: ['task-finished', 'log-hit', 'training-anomaly'], cooldownMs: 60000 });
function queue({ directory = temporary(), settings = options(), deliver = vi.fn(async () => ({ delivered: true })), channel = 'workbench', now = Date.now } = {}) {
  const store = new HistoryStore(directory);
  const service = new NotificationService({ store, channel, settings: () => settings, deliver, now });
  const close = async () => { await service.close(); await store.close(); };
  clean.push(close);
  return { directory, settings, store, service, deliver, close, list: () => store.request('notificationList', { destination: endpointId(settings) }) };
}

describe('durable notification outbox', () => {
  it('retains a validated copy of an existing research database before migration', async () => {
    const directory = temporary(), file = path.join(directory, 'monitoring.sqlite');
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE research_runs(id TEXT PRIMARY KEY,server_id TEXT,created_at INTEGER,workspace_id TEXT); INSERT INTO research_runs VALUES(1,2,3,4);');
    db.close();
    const { list } = queue({ directory });
    expect(await list()).toEqual([]);
    const backup = new DatabaseSync(file + '.pre-notifications-v1.sqlite', { readOnly: true });
    try {
      expect(backup.prepare('SELECT * FROM research_runs').get()).toMatchObject({ id: '1' });
      expect(backup.prepare("SELECT name FROM sqlite_master WHERE name='notifications'").get()).toBeUndefined();
    } finally { backup.close(); }
  });
  it('deduplicates by event ID, hides endpoints and delivers distinct completions even during cooldown', async () => {
    const { service, deliver, store, list } = queue();
    const first = { ...event('a'), deliveryPlan: service.plan('task-finished') };
    await Promise.all([service.offer(first), service.offer(first), service.offer(event('b'))]);
    await Promise.all([service.flush(), service.flush()]);
    await service.recover([first, event('missing-intent')]); await service.flush();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[0][3]).toBe('a');
    expect(JSON.stringify(deliver.mock.calls[0][1])).not.toContain('private');
    expect(JSON.stringify(await list())).not.toContain('private');
    expect(await list()).toHaveLength(2);
    expect(await store.request('notificationList', { serverId: 'other' })).toEqual([]);
    await expect(service.retry('a')).rejects.toThrow(/eligible/);
  });
  it('backs off, persists attempts on restart, then succeeds', async () => {
    let now = Date.now() + 10000;
    const item = queue({ now: () => now, deliver: vi.fn(async () => { throw new Error('HTTP 503'); }) });
    await item.service.offer(event('a')); await item.service.flush();
    expect((await item.list())[0]).toMatchObject({ status: 'retrying', attempts: 1, nextAt: now + 15000 });
    await item.close();
    const restarted = queue({ directory: item.directory, now: () => now });
    await restarted.service.flush(); expect(restarted.deliver).not.toHaveBeenCalled();
    now += 15000; await restarted.service.flush();
    const [row] = await restarted.list();
    expect(row).toMatchObject({ status: 'delivered', attempts: 2, nextAt: null });
    expect(row.history.map((h) => h.status)).toEqual(['retrying', 'delivered']);
  });
  it('interrupts HTTPS at shutdown and never repeats a possibly sent request', async () => {
    const started = Promise.withResolvers();
    const first = queue({ deliver: (_url, _body, _adapter, _id, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('Interrupted'), { uncertain: true })));
      started.resolve();
    }) });
    await first.service.offer(event('inflight'));
    const draining = first.service.flush();
    await started.promise;
    await first.close(); await draining;
    const next = queue({ directory: first.directory });
    await next.service.flush();
    expect(next.deliver).not.toHaveBeenCalled();
    expect((await next.list())[0]).toMatchObject({ status: 'uncertain', attempts: 1, history: [{ status: 'uncertain' }] });
  });
  it('requires explicit consent after an interrupted request, rejects obsolete leases', async () => {
    const first = queue();
    await first.service.offer(event('a'));
    const lease = await first.store.request('notificationClaim', { destination: first.service.destination() });
    await first.close();
    const next = queue({ directory: first.directory });
    await next.service.flush();
    expect(next.deliver).not.toHaveBeenCalled();
    expect((await next.list())[0]).toMatchObject({ status: 'uncertain', retryable: true });
    await expect(next.store.request('notificationFinish', { ...lease, delivered: true })).rejects.toThrow(/lease/);
    await expect(next.service.retry('a')).rejects.toThrow(/eligible/);
    await next.service.retry('a', true); await next.service.flush();
    expect(next.deliver).toHaveBeenCalledOnce();
  });
  it('never replays to a new endpoint, across channels, or after disabling', async () => {
    const { settings, service, deliver, store, list } = queue();
    await service.offer(event('original'));
    const alerts = new NotificationService({ store, channel: 'alerts', settings: () => settings, deliver });
    await alerts.flush();
    expect(deliver).not.toHaveBeenCalled();
    settings.url = 'https://new.example.org'; await service.flush();
    await service.offer(event('filtered', 'schedule-start'));
    settings.enabled = false; await service.offer(event('disabled'));
    settings.enabled = true; await service.flush(); await alerts.close();
    expect((await list()).map((r) => r.status).sort()).toEqual(['disabled', 'disabled', 'filtered']);
    expect(deliver).not.toHaveBeenCalled();
  });
  it('persists only new anomaly intents in the transaction, with independent run cooldowns', async () => {
    const { service, store, deliver, list } = queue();
    const plan = service.plan('training-anomaly');
    for (const runId of ['run-1', 'run-2']) {
      await store.request('runCreate', { id: runId, name: 'same', serverId: 'srv' });
      const append = (sourceId, deliveryPlan = plan) => store.request('runAppend', { runId, events: [{ at: Date.now(), kind: 'nan', sourceId, evidence: 'loss=nan' }], deliveryPlan });
      await append('line-1'); await append('line-1'); await append('line-2');
      await expect(append('line-3', { ...plan, destination: 'bad' })).rejects.toThrow();
      expect((await store.request('runGet', { id: runId })).events).toHaveLength(2);
    }
    await service.flush();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect((await list()).filter((r) => r.status === 'cooldown')).toHaveLength(2);
  });
  it('caps automatic attempts and preserves a manual recovery history for 30 days', () => {
    const db = new DatabaseSync(':memory:'); clean.push(() => db.close());
    const jobs = new NotificationDatabase(db), destination = endpointId(options());
    jobs.enqueue({ event: event('a'), destination });
    let now = Date.now() + 100;
    for (let i = 1; i <= 5; i++) {
      const item = jobs.claim({ destination, now });
      const result = jobs.finish({ ...item, now, delivered: false, error: 'token=private' });
      expect(result.nextAt).toBe(i === 5 ? null : now + 15000 * 3 ** (i - 1));
      now = result.nextAt || now;
    }
    expect(jobs.claim({ destination, now })).toBeNull();
    expect(jobs.list({ destination })[0]).toMatchObject({ error: 'token=[REDACTED]', status: 'failed', retryable: true });
    jobs.retry({ id: 'a', destination });
    const item = jobs.claim({ destination, now }); jobs.finish({ ...item, now, delivered: true });
    expect(jobs.list()[0].history).toHaveLength(6);
    jobs.cleanup(now + 30 * 86400000 + 1); expect(jobs.list()).toEqual([]);
  });
  it('never stores a clear hook path, including legacy settings and missing OS storage', () => {
    const directory = temporary(), file = path.join(directory, 'webhook.json');
    const secrets = { encrypt: (s) => s ? 'enc:opaque' : '', decrypt: (s) => s === 'enc:opaque' ? options().url : s, encryptionAvailable: () => true };
    fs.writeFileSync(file, JSON.stringify({ url: options().url }));
    const endpoint = new AlertEndpoint(directory, secrets);
    expect(endpoint.info()).toEqual({ configured: true, endpoint: 'https://hooks.example.org', sessionOnly: false, locked: false });
    expect(fs.readFileSync(file, 'utf8')).not.toContain('private');
    expect(new AlertEndpoint(directory, secrets).url).toBe(options().url);
    expect(() => endpoint.save('http://example.org')).toThrow(/HTTPS/);
    const manager = new ProductivityManager({ directory }).init();
    manager.notificationSave(options());
    expect(fs.readFileSync(manager.file, 'utf8')).not.toContain('private');
    expect(manager.notificationGet()).toMatchObject({ enabled: true, sessionOnly: true });
    expect(new ProductivityManager({ directory }).init().notificationGet().enabled).toBe(false);
  });
  it('retains an encrypted alert endpoint if the OS key store goes offline', () => {
    const directory = temporary(), file = path.join(directory, 'webhook.json');
    const secrets = { encrypt: () => '', decrypt: () => options().url, encryptionAvailable: () => false };
    fs.writeFileSync(file, JSON.stringify({ url: 'enc:opaque' }));
    const endpoint = new AlertEndpoint(directory, secrets);
    endpoint.save(options().url);
    expect(() => endpoint.save('https://new.example/hook')).toThrow(/Unlock/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).url).toBe('enc:opaque');
    endpoint.save('');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).url).toBe('');
  });
  it('validates Feishu and bot application acknowledgements and transport statuses', () => {
    const payload = { event: { title: 'Training', body: 'Complete' } };
    expect(formatPayload(webhookUrl('https://open.feishu.cn/bot'), payload)).toEqual({ msg_type: 'text', content: { text: 'Training\nComplete' } });
    expect(formatPayload(webhookUrl('https://other.example/open.feishu.cn'), payload)).toEqual(payload);
    expect(accepted('feishu', 200, '{"code":0}')).toEqual({ delivered: true });
    expect(accepted('webhook', 204, '')).toEqual({ delivered: true });
    expect(() => accepted('bot', 200, '{"errcode":2001}')).toThrow(/2001/);
    expect(() => accepted('feishu', 200, 'invalid')).toThrow(/confirmation/);
    for (const [status, retryable] of [[307, false], [401, false], [429, true], [502, true]]) {
      expect(() => accepted('webhook', status, '')).toThrow(expect.objectContaining({ retryable }));
    }
  });
});
