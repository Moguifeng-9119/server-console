const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const object = (item) => item !== null && typeof item === 'object' && !Array.isArray(item);
const records = (value) => Array.isArray(value) && value.every(object);
const strings = (value) => Array.isArray(value) && value.every((s) => typeof s === 'string');
const fields = (item, keys) => keys.every((key) => typeof item[key] === 'string' && item[key].length > 0);
const unique = (entries, key) => entries.length === new Set(entries.map((e) => e[key])).size;

// These files can contain commands, paths and webhook preferences. Keep raw
// bytes local, never put parser errors (which can contain data) in the UI.
class StateFile {
  constructor(file) {
    this.file = file;
    this.warning = undefined;
  }
  load(valid) {
    if (!this.file) return;
    const file = path.basename(this.file);
    let raw;
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile()) { this.warning = { file, locked: true }; return; }
      raw = fs.readFileSync(this.file);
    } catch (error) {
      if (error.code !== 'ENOENT') this.warning = { file, locked: true };
      return;
    }
    try {
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      // Older versions must never rewrite a newer schema.
      if (object(value) && value.version != null && value.version !== 1) {
        this.warning = { file, locked: true };
        return;
      }
      if (valid(value)) return value;
    } catch { /* preserve the original bytes below */ }
    const backup = file + '.damaged-' + crypto.randomUUID();
    try {
      fs.writeFileSync(path.join(path.dirname(this.file), backup), raw, { flag: 'wx', mode: 0o600, flush: true });
      this.warning = { file, backup, locked: false };
    } catch {
      this.warning = { file, locked: true };
    }
  }
  assertWritable() {
    if (this.warning?.locked) throw new Error(this.warning.file + ' is read-only. Check the file and restart ServerConsole.');
  }
  write(data) {
    this.assertWritable();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

function validWorkbench(data) {
  const lists = ['tasks', 'queues', 'slurm', 'watches', 'rules', 'events', 'templates', 'logs', 'env'];
  if (!object(data) || lists.some((key) => data[key] !== undefined && !records(data[key]))) return false;
  const tasks = data.tasks || [], queues = data.queues || [];
  if (!unique(tasks, 'id') || !unique(queues, 'serverId') || !unique(data.slurm || [], 'id')) return false;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return tasks.every((task) => fields(task, ['id', 'serverId', 'command']) &&
    (task.schedule == null || (object(task.schedule) && (!task.schedule.enabled || Array.isArray(task.schedule.days))))) &&
    queues.every((q) => fields(q, ['serverId']) && typeof q.paused === 'boolean' && typeof q.stopOnFailure === 'boolean' &&
      Number.isSafeInteger(q.revision) && q.revision >= 0 && strings(q.ids) && new Set(q.ids).size === q.ids.length &&
      q.ids.every((id) => byId.get(id)?.serverId === q.serverId)) &&
    (data.slurm || []).every((r) => fields(r, ['id', 'serverId', 'name', 'status']));
}

function validProductivity(data) {
  if (!object(data)) return false;
  if (data.workspaces !== undefined && (!records(data.workspaces) || data.workspaces.length > 1000 ||
      !unique(data.workspaces, 'id') || !data.workspaces.every((item) =>
        fields(item, ['id', 'serverId', 'name', 'cwd']) && item.cwd.startsWith('/') &&
        ['gpu', 'sessionName', 'logPath', 'taskId'].every((key) => item[key] == null || typeof item[key] === 'string') &&
        ['remotePort', 'localPort'].every((key) => item[key] == null || Number.isInteger(item[key]) && item[key] > 0 && item[key] <= 65535)))) return false;
  return (data.importResults === undefined || records(data.importResults) && data.importResults.every((record) =>
    fields(record, ['operationId']) && ['committed', 'failed'].includes(record.status) &&
    Number.isFinite(record.at) && (record.error == null || typeof record.error === 'string'))) && (data.notification === undefined ||
      object(data.notification) && (data.notification.url == null || typeof data.notification.url === 'string') &&
      (data.notification.types == null || strings(data.notification.types)));
}

function validPairs(data) {
  return records(data) && unique(data, 'id') && data.every((pair) => fields(pair, ['id', 'serverId', 'localDir', 'remoteDir']) &&
    path.isAbsolute(pair.localDir) && pair.remoteDir.startsWith('/') && (pair.excludes == null || strings(pair.excludes)) &&
    (pair.inflight == null || records(pair.inflight) && pair.inflight.every((b) => strings(b.taskIds) && fields(b, ['groupId']))));
}

function validSyncRuns(data) {
  return records(data) && unique(data, 'id') && data.every((run) => fields(run, ['id', 'serverId', 'status']) &&
    object(run.plan) && ['upload', 'download'].includes(run.plan.direction) &&
    fields(run.plan, ['remoteDir', 'localDir']) && strings(run.taskIds) &&
    (run.copies == null || records(run.copies)) && records(run.deletions) &&
    Number.isSafeInteger(run.deleted) && run.deleted >= 0 && run.deleted <= run.deletions.length);
}

function validTransfers(data) {
  return records(data) && unique(data, 'id') && data.every((record) => fields(record, ['id']) &&
    ['upload', 'download', 'relay'].includes(record.kind) && (record.stagedUploads == null || strings(record.stagedUploads)) &&
    (record.stagedDownloads == null || strings(record.stagedDownloads)));
}

module.exports = { StateFile, validWorkbench, validProductivity, validPairs, validSyncRuns, validTransfers, records, strings };
