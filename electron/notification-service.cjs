const fs = require('node:fs');
const path = require('node:path');
const { endpointId, deliveryPlan } = require('./notification-db.cjs');
const { webhookUrl, sendWebhook } = require('./webhook.cjs');

class NotificationService {
  constructor({ store, settings, channel = 'workbench', deliver = sendWebhook, onError = (_error) => {}, now = Date.now }) {
    this.store = store; this.settings = settings; this.channel = channel; this.deliver = deliver;
    this.onError = onError; this.now = now; this.pending = new Set(); this.closed = false;
    this.stop = new AbortController();
  }
  plan(type) { return { channel: this.channel, ...deliveryPlan(this.settings(), type) }; }
  destination() { return endpointId(this.settings()); }
  async offer(event) {
    if (this.closed) throw new Error('Notification service closed');
    const plan = event.deliveryPlan || this.plan(event.type);
    const request = this.store.request('notificationEnqueue', { event, ...plan, channel: this.channel });
    this.pending.add(request);
    try { return await request; }
    finally { this.pending.delete(request); this.wake(); }
  }
  async recover(events) {
    // Only re-queue events with an intent persisted at observation time.
    // The primary key preserves delivery outcomes across restarts.
    for (const event of events.slice().reverse()) {
      if (this.closed) return;
      if (!event?.id || !event.deliveryPlan || event.at < this.now() - 30 * 86400000) continue;
      try { await this.offer(event); } catch (error) { this.onError(error); }
    }
  }
  async retry(id, confirm = false) {
    const result = await this.store.request('notificationRetry', { id, destination: this.destination(), channel: this.channel, confirm });
    this.wake(); return result;
  }
  async send(item, destination) {
    const settings = this.settings();
    if (endpointId(settings) !== destination || !settings.types?.includes(item.event.type)) {
      return { delivered: false, retryable: false, error: 'Notifications disabled or destination changed' };
    }
    const event = item.event;
    const payload = this.channel === 'alerts' ? { text: '【' + event.title + '】' + event.body } : { application: 'ServerConsole', event };
    try {
      const result = await this.deliver(webhookUrl(settings.url), payload, settings.adapter, item.id, this.stop.signal);
      return result?.delivered === true ? { delivered: true } : { delivered: false, uncertain: true, error: 'Missing webhook confirmation' };
    } catch (error) {
      return { delivered: false, error: String(error?.message || 'Webhook failed'), retryable: error?.retryable !== false, uncertain: !!error?.uncertain };
    }
  }
  async drain() {
    while (!this.closed) {
      this.again = false;
      const destination = this.destination();
      const item = await this.store.request('notificationClaim', { destination, channel: this.channel, now: this.now() });
      if (!item) { if (this.again) continue; return; }
      const result = this.closed ? { delivered: false, error: 'Paused during shutdown', retryable: true } : await this.send(item, destination);
      await this.store.request('notificationFinish', { id: item.id, lease: item.lease, ...result, now: this.now() });
    }
  }
  flush() {
    if (this.current) { this.again = true; return this.current; }
    this.current = this.drain().finally(() => {
      this.current = null;
      if (this.again) this.wake();
    });
    return this.current;
  }
  wake() {
    if (this.timer && !this.closed) void this.flush().catch(this.onError);
  }
  start() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => this.wake(), 5000); this.timer.unref(); this.wake();
  }
  async close() {
    this.closed = true; clearInterval(this.timer); this.stop.abort();
    await Promise.allSettled([...this.pending, this.current]);
  }
}

// The legacy threshold webhook is independent from the workbench webhook.
// Loading the settings panel must never return a token or hook path.
class AlertEndpoint {
  constructor(directory, credentials) {
    this.credentials = credentials;
    this.file = path.join(directory, 'webhook.json'); this.url = ''; this.locked = false;
    if (!fs.existsSync(this.file)) return;
    try {
      const stored = JSON.parse(fs.readFileSync(this.file, 'utf8')).url || '';
      this.sealed = typeof stored === 'string' && stored.startsWith('enc:') ? stored : '';
      const url = credentials.decrypt(stored);
      if (stored && !url) this.locked = true;
      else if (url && !stored.startsWith('enc:')) this.save(url);
      else if (url) this.url = webhookUrl(url).toString();
    } catch { this.locked = true; }
  }
  save(value) {
    const url = value ? webhookUrl(value).toString() : '';
    const sealed = url && this.sealed && this.url === url ? this.sealed : this.credentials.encrypt(url);
    if (url && !sealed && this.sealed) throw new Error('Unlock secure storage before replacing this webhook');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ url: sealed }), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
    this.url = url; this.sealed = sealed; this.locked = false;
    return true;
  }
  settings() { return { enabled: !!this.url, url: this.url, adapter: 'auto', types: ['desktop-alert'], cooldownMs: 10000 }; }
  info() { return { configured: !!this.url, endpoint: this.url ? new URL(this.url).origin : '', sessionOnly: !this.credentials.encryptionAvailable(), locked: this.locked }; }
}
module.exports = { NotificationService, AlertEndpoint };
