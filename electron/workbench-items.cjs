// One definition for interactive saves, collector rules and configuration imports.
// Only fields parsed by the shared schemas may be written into the workbench.
function workbenchItem(kind, record, serverId) {
  const { alertRuleSchema, gpuWatchSchema, commandTemplateSchema } = require('./generated/schema.js');
  const id = record.id;
  if (id != null && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))) throw new Error('Invalid item ID');
  if (kind === 'templates') {
    const result = commandTemplateSchema.safeParse(record);
    if (!result.success) throw new Error('Invalid command template');
    return { id, ...result.data };
  }
  if (kind === 'watches') {
    const result = gpuWatchSchema.safeParse(record);
    if (!serverId || !result.success) throw new Error('Invalid GPU reminder');
    return { id, serverId, ...result.data };
  }
  if (kind !== 'rules') throw new Error('Unknown configuration section');
  const result = alertRuleSchema.safeParse(record);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (field === 'metric') throw new Error('Invalid alert metric');
    if (field === 'quietStart' || field === 'quietEnd') throw new Error('Invalid quiet hours');
    if (field === 'recovery') throw new Error('Invalid recovery threshold. Recovery must provide hysteresis');
    throw new Error('Invalid alert rule');
  }
  return { id, serverId, ...result.data };
}

function mergeItems(current, imported) {
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const item of imported) {
    const existing = merged.get(item.id);
    if (existing && (existing.serverId || '') !== (item.serverId || '')) throw new Error('Backup item belongs to another server');
    merged.set(item.id, item);
  }
  if (merged.size > 500) throw new Error('Backup item limit exceeded');
  return [...merged.values()];
}
module.exports = { workbenchItem, mergeItems };
