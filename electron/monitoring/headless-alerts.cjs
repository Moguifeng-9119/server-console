const crypto = require('node:crypto');
const { WorkbenchManager } = require('../workbench.cjs');
const { NotificationService } = require('../notification-service.cjs');
const { webhookUrl } = require('../webhook.cjs');

async function headlessAlerts({ directory, servers, rules = [], watches = [], store, endpoint, deliver, onError }) {
  if (![rules, watches].every((list) => Array.isArray(list) && list.length <= 500)) throw new Error('Invalid collector rules');
  const url = endpoint?.url ? webhookUrl(endpoint.url).toString() : '';
  const adapter = endpoint?.adapter || 'auto';
  if (!['auto', 'webhook', 'feishu'].includes(adapter)) throw new Error('Invalid webhook adapter');
  const settings = { enabled: Boolean(url), url, adapter, types: ['rule-triggered', 'rule-recovered', 'gpu-available'] };
  const queue = new NotificationService({ store, settings: () => settings, deliver, onError });
  const manager = new WorkbenchManager({
    directory, collector: true, getServers: () => servers, getConnection: () => null, deliveryPlan: (type) => queue.plan(type),
    onEvent: (event) => { if (event?.id) void queue.offer(event).catch(onError); },
  });
  // A separate file is intentional. A collector never resumes desktop tasks,
  // shell templates or log watchers even when given an existing data directory.
  manager.init();
  if (manager.stateFile.warning) onError(new Error('Unable to load the collector alert history. Check collector-alerts.json.'));
  const previous = manager.data;
  const config = new WorkbenchManager({ directory, getServers: () => servers, getConnection: () => null });
  config.persist = () => {};
  const ids = new Set();
  for (const [kind, entries] of [['rule', rules], ['watch', watches]]) {
    for (const value of entries) {
      if (!value || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id || '') || ids.has(value.id)) throw new Error('A unique collector rule ID is required');
      ids.add(value.id);
      if (!servers.some((s) => s.id === value.serverId)) throw new Error('Unknown server for collector rule');
      if (kind === 'watch' && (!Number.isFinite(value.minFreeGiB) || value.minFreeGiB < 0)) throw new Error('Invalid collector memory threshold');
      await config.request({ ...value, operation: kind + 'Save' });
    }
  }
  const signature = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  for (const watch of config.data.watches) {
    const stamp = signature(watch);
    const previousWatch = previous.watches.find((item) => item.id === watch.id && item.signature === stamp);
    if (previousWatch?.firedAt) { watch.firedAt = previousWatch.firedAt; watch.enabled = false; }
    watch.signature = stamp;
  }
  for (const rule of config.data.rules) {
    const stamp = signature(rule);
    const last = previous.events.find((event) => event.ruleId === rule.id && event.serverId === rule.serverId && event.ruleSignature === stamp);
    if (last?.type === 'rule-triggered') {
      manager.progress.set('rule:' + rule.id + ':' + rule.serverId, { active: true, notified: last.at, devices: new Map() });
    }
    rule.signature = stamp;
  }
  manager.data = { ...config.data, events: previous.events.slice(0, 1000) };
  const emit = manager.event.bind(manager);
  manager.event = (type, serverId, title, body, extra = {}) => {
    const rule = manager.data.rules.find((item) => item.id === extra['ruleId']);
    return emit(type, serverId, title, body, { ...extra, ruleSignature: rule?.signature });
  };
  manager.persist();
  await queue.recover(manager.data.events);
  queue.start();
  return {
    observe: (snapshot) => manager.consumeSnapshot(snapshot),
    owns: (id) => manager.data.rules.some((rule) => rule.serverId === id && rule.enabled) ||
      manager.data.watches.some((watch) => watch.serverId === id && (watch.enabled || watch.firedAt)),
    async close() { try { manager.close(); } finally { await queue.close(); } },
  };
}
module.exports = { headlessAlerts };
