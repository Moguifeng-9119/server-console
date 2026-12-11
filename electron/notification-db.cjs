const crypto = require('node:crypto');
const { redactText } = require('./redaction.cjs');
const DAY = 86400000;
const MAX_ATTEMPTS = 5;

function clean(value, max) {
  return redactText(String(value ?? '').slice(0, max)).replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]');
}
function deliveryPlan(settings, type) {
  const destination = endpointId(settings);
  if (!destination) return { status: 'disabled' };
  if (!settings.types?.includes(type)) return { status: 'filtered' };
  return { destination, status: 'pending', cooldownMs: settings.cooldownMs || 0 };
}
function normalizeEvent(event) {
  if (!event || typeof event.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,300}$/.test(event.id)) throw new Error('Invalid notification ID');
  if (typeof event.type !== 'string' || typeof event.serverId !== 'string' || !/^[\w-]{1,80}$/.test(event.type) || !/^[\w-]{1,100}$/.test(event.serverId)) throw new Error('Invalid event scope');
  if (!Number.isSafeInteger(event.at) || event.at < 0) throw new Error('Invalid event time');
  return { id: event.id, type: event.type, serverId: event.serverId, title: clean(event.title, 240), body: clean(event.body, 2000), at: event.at };
}
function endpointId(settings) {
  return settings?.enabled && settings.url ? crypto.createHash('sha256').update((settings.adapter || 'auto') + '\n' + settings.url).digest('hex') : '';
}

class NotificationDatabase {
  constructor(db) {
    this.db = db;
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY,server_id TEXT NOT NULL,at INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,event TEXT NOT NULL,channel TEXT NOT NULL,destination TEXT NOT NULL,bucket TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER,error TEXT NOT NULL DEFAULT '',lease TEXT,history TEXT NOT NULL DEFAULT '[]');" +
      'CREATE INDEX IF NOT EXISTS notifications_due ON notifications(channel,status,next_at);' +
      'CREATE INDEX IF NOT EXISTS notifications_bucket ON notifications(bucket,created DESC);' +
      'CREATE INDEX IF NOT EXISTS notifications_server ON notifications(server_id,created DESC);' +
      'CREATE INDEX IF NOT EXISTS notifications_recent ON notifications(created DESC);'
    );
    // A crash after POST but before its acknowledgement cannot be replayed
    // safely for arbitrary webhooks. Leave that decision to the user.
    this.db.prepare("UPDATE notifications SET status='uncertain',error='Interrupted before confirmation',lease=NULL,next_at=NULL WHERE status='sending'").run();
  }
  enqueue({ event, destination = '', status, channel = 'workbench', cooldownMs = 0 }) {
    const data = normalizeEvent(event), now = Date.now();
    let state = status || (destination ? 'pending' : 'disabled');
    if (!['workbench', 'alerts'].includes(channel)) throw new Error('Invalid notification channel');
    if (!['pending', 'disabled', 'filtered'].includes(state) ||
        destination && !/^[a-f0-9]{64}$/.test(destination) || !destination && state === 'pending') throw new Error('Invalid notification destination');
    // Do not collapse completions from distinct runs. Rate-limit noisy repeated
    // log hits and anomalies within their own run and rule, including restarts.
    const subject = event.logId || event.ruleId || event.runId || '';
    const bucket = ['log-hit', 'training-anomaly', 'rule-triggered', 'desktop-alert'].includes(data.type)
      ? crypto.createHash('sha256').update(JSON.stringify([channel, destination, data.serverId, data.type, subject, data.title])).digest('hex') : '';
    if (state === 'pending' && bucket && cooldownMs > 0 && this.db.prepare(
      "SELECT 1 FROM notifications WHERE bucket=? AND created>? AND status NOT IN ('filtered','disabled','failed','cooldown') LIMIT 1"
    ).get(bucket, now - Math.min(3600000, cooldownMs))) state = 'cooldown';
    const result = this.db.prepare('INSERT OR IGNORE INTO notifications (id,server_id,at,created,updated,event,channel,destination,bucket,status,next_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(data.id, data.serverId, data.at, now, now, JSON.stringify(data), channel, destination, bucket, state, state === 'pending' ? now : null);
    return { inserted: !!result.changes };
  }
  claim({ destination, channel = 'workbench', now = Date.now() }) {
    if (!Number.isSafeInteger(now)) throw new Error('Invalid claim time');
    this.db.prepare("UPDATE notifications SET status='disabled',error='Destination disabled or changed',updated=?,next_at=NULL WHERE status IN ('pending','retrying') AND channel=? AND destination<>? AND next_at IS NOT NULL").run(now, channel, destination);
    if (!destination) return null;
    const item = this.db.prepare("SELECT * FROM notifications WHERE status IN ('pending','retrying') AND next_at<=? AND channel=? AND destination=? ORDER BY next_at,created,rowid LIMIT 1").get(now, channel, destination);
    if (!item) return null;
    const lease = crypto.randomUUID();
    this.db.prepare("UPDATE notifications SET lease=?,status='sending',attempts=attempts+1,next_at=NULL,updated=? WHERE id=?").run(lease, now, item.id);
    return { id: item.id, event: JSON.parse(item.event), lease, attempt: item.attempts + 1 };
  }
  finish({ id, lease, delivered, error, retryable = true, uncertain = false, now = Date.now() }) {
    const item = this.db.prepare("SELECT * FROM notifications WHERE id=? AND status='sending' AND lease=?").get(id, lease);
    if (!item) throw new Error('Notification lease expired');
    const retry = !delivered && !uncertain && retryable && item.attempts < MAX_ATTEMPTS;
    const next = retry ? now + 15000 * 3 ** (item.attempts - 1) : null;
    const status = delivered ? 'delivered' : uncertain ? 'uncertain' : retry ? 'retrying' : 'failed';
    const reason = delivered ? '' : clean(error || 'Delivery failed', 300);
    const history = [...JSON.parse(item.history), { at: now, status, error: reason }].slice(-20);
    this.db.prepare('UPDATE notifications SET status=?,updated=?,next_at=?,error=?,lease=NULL,history=? WHERE id=?')
      .run(status, now, next, reason, JSON.stringify(history), id);
    return { status, nextAt: next };
  }
  retry({ id, destination, channel = 'workbench', confirm = false }) {
    if (!destination) throw new Error('Notifications are disabled');
    const now = Date.now();
    const result = this.db.prepare("UPDATE notifications SET status='pending',updated=?,attempts=0,next_at=?,error='' WHERE id=? AND channel=? AND destination=? AND (status IN ('failed','retrying') OR (status='uncertain' AND ?=1))").run(now, now, id, channel, destination, confirm === true ? 1 : 0);
    if (!result.changes) throw new Error('This notification is no longer eligible for retry');
    return true;
  }
  list({ serverId = '', limit = 100, destination = '', alertsDestination = '' } = {}) {
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
    const rows = serverId ? this.db.prepare('SELECT * FROM notifications WHERE server_id=? ORDER BY created DESC,rowid DESC LIMIT ?').all(serverId, cap)
      : this.db.prepare('SELECT * FROM notifications ORDER BY created DESC,rowid DESC LIMIT ?').all(cap);
    return rows.map((row) => ({ ...JSON.parse(row.event), channel: row.channel, status: row.status, error: row.error, attempts: row.attempts, nextAt: row.next_at, updated: row.updated,
      retryable: !!row.destination && (row.channel === 'alerts' ? alertsDestination : destination) === row.destination && ['failed', 'uncertain', 'retrying'].includes(row.status),
      history: JSON.parse(row.history) }));
  }
  cleanup(now) {
    this.db.prepare("DELETE FROM notifications WHERE updated<? AND status NOT IN ('pending','sending','retrying')").run(now - 30 * DAY);
    this.db.prepare("DELETE FROM notifications WHERE updated<? AND status='retrying' AND next_at IS NULL").run(now - 30 * DAY);
  }
}
module.exports = { NotificationDatabase, endpointId, normalizeEvent, deliveryPlan };
