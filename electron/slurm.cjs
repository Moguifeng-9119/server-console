const crypto = require('node:crypto');
const { redact } = require('./redaction.cjs');

const quote = (value) => "'" + value.replace(/'/g, "'\\''") + "'";
const jobId = /^[1-9]\d{0,14}$/;
const user = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,127}\$?$/;
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/;
const commandEnv = 'export LC_ALL=C TZ=UTC0 SLURM_TIME_FORMAT=standard; unset SLURM_CLUSTERS; owner=$(id -un) || exit 1; ';
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'dismissed']);
const failed = new Set(['FAILED', 'TIMEOUT', 'OUT_OF_MEMORY', 'BOOT_FAIL', 'NODE_FAIL', 'DEADLINE', 'REVOKED', 'PREEMPTED', 'SPECIAL_EXIT']);
const message = (error) => redact(String(error?.message || error)).slice(0, 500);

function scriptFor(draft, id) {
  const cwd = draft.cwd === '~' ? '"$HOME"' : quote(draft.cwd);
  const script = [
    '#!/bin/sh', '#SBATCH --job-name=' + draft.name, '#SBATCH --time=' + draft.time,
    draft.partition && '#SBATCH --partition=' + draft.partition,
    draft.gpus !== '0' && '#SBATCH --gpus=' + draft.gpus,
    '#SBATCH --comment=sc-' + id,
    'set -e', 'cd -- ' + cwd, 'exec sh -c ' + quote('\n' + draft.command),
  ].filter(Boolean).join('\n') + '\n';
  // Print a header before submission so that only a completed sbatch call
  // yields a rejection or a job number. A lost SSH reply remains uncertain.
  const command = commandEnv + 'cd -- ' + cwd + ' || exit 1; ' +
    'command -v sbatch >/dev/null || exit 1; ' +
    'printf "__SC_SUBMIT__%s|%s\\n" "$owner" "$(date -u +%Y-%m-%dT%H:%M:%S)"; ' +
    'printf %s ' + quote(script) + ' | sbatch --parsable 2>&1; rc=$?; printf "\\n__SC_RC__%s\\n" "$rc"';
  if (Buffer.byteLength(command) > 120 * 1024) throw new Error('Slurm script exceeds the SSH command limit');
  return { script, command };
}

function submission(stdout) {
  const parsed = /^__SC_SUBMIT__([^|\r\n]+)\|([^\r\n]+)\r?\n([\s\S]*?)\r?\n__SC_RC__(\d{1,3})\s*$/.exec(stdout);
  if (!parsed || !user.test(parsed[1]) || !stamp.test(parsed[2])) throw new Error('Unrecognized Slurm submission response');
  const [, owner, sentAt, output, code] = parsed;
  const fields = { owner, sentAt };
  const numbers = output.trim().split(/\r?\n/).map((s) => /^([1-9]\d{0,14})(?:;([A-Za-z0-9_.-]{1,128}))?$/.exec(s.trim())).filter(Boolean);
  if (!numbers.length && +code !== 0) return { ...fields, status: 'failed', state: 'REJECTED', error: message(output || 'sbatch exited with ' + code) };
  if (numbers.length !== 1 || +code !== 0) return { ...fields, status: 'unknown', error: 'Slurm submission was not confirmed' };
  return { ...fields, jobId: numbers[0][1], cluster: numbers[0][2] || '', status: 'submitted', error: '' };
}

function parseRows(output, history = false) {
  const [identity, ...lines] = output.trimEnd().split(/\r?\n/);
  const owner = identity?.startsWith('__SC_USER__') ? identity.slice(11) : '';
  if (!user.test(owner)) throw new Error('Unable to verify Slurm account');
  const rows = [];
  for (const line of lines) {
    const parts = line.split('|');
    const [id, account, state, submitted, name] = parts;
    if (!jobId.test(id) || account !== owner || !stamp.test(submitted) || !state || !name) continue;
    const exit = history ? /^(\d+):(\d+)$/.exec(parts[5]) : null;
    rows.push({ jobId: id, owner, state: state.split(/[ +]/)[0], submitted, name,
      comment: parts.slice(history ? 6 : 5).join('|'),
      exitCode: exit ? +exit[1] : null, signal: exit ? +exit[2] : null });
  }
  return { owner, rows };
}

function match(record, row, accounting) {
  if (record.owner && record.owner !== row.owner || record.jobId && record.jobId !== row.jobId ||
      record.name !== row.name || record.submitted && record.submitted !== row.submitted) return false;
  if (row.comment === 'sc-' + record.id) return true;
  // Some sites omit comments from accounting. Require the acknowledged ID,
  // owner, name and submission time, never just an ID that Slurm may reuse.
  if (!accounting || row.comment || !record.jobId || !record.owner) return false;
  if (record.submitted) return true;
  const elapsed = Date.parse(row.submitted + 'Z') - Date.parse(record.sentAt + 'Z');
  return elapsed >= -5000 && elapsed <= 120000;
}

function observed(row) {
  const { state, owner, jobId, submitted, exitCode, signal } = row;
  let status = 'unknown';
  if (state === 'COMPLETED') status = signal || exitCode ? 'failed' : 'succeeded';
  else if (failed.has(state)) status = 'failed';
  else if (state === 'CANCELLED') status = 'cancelled';
  else if (['PENDING', 'CONFIGURING', 'REQUEUED', 'REQUEUE_FED', 'RESV_DEL_HOLD'].includes(state)) status = 'queued';
  else if (['RUNNING', 'COMPLETING', 'STAGE_OUT', 'SIGNALING'].includes(state)) status = 'running';
  else if (['SUSPENDED', 'STOPPED', 'REQUEUE_HOLD'].includes(state)) status = 'suspended';
  return { jobId, state, owner, submitted, status, exitCode, signal, error: '' };
}

const queryHeader = commandEnv + 'printf "__SC_USER__%s\\n" "$owner"; ';
const activeCommand = queryHeader + 'squeue --local --noheader --user="$owner" --format="%i|%u|%T|%V|%j|%k"';
const accountingCommand = (records) => {
  const ids = records.map((record) => record.jobId);
  // Limit scans when the connection was lost before the job number arrived.
  const query = ids.every((id) => jobId.test(id)) ? '--jobs=' + ids.join(',') : '--starttime=now-7days';
  return queryHeader + 'sacct --local -X -n -P --user="$owner" ' + query +
    ' --format=JobIDRaw,User,State,Submit,JobName,ExitCode,Comment';
};

class SlurmManager {
  constructor(workbench) {
    this.owner = workbench;
    this.previews = new Map();
    this.inFlight = new Map();
    this.cancelling = new Set();
    this.submitting = new Set();
    this.errors = new Map();
  }
  records(serverId) { return this.owner.data.slurm.filter((r) => r.serverId === serverId); }
  pending(serverId) { return this.records(serverId).filter((r) => !terminal.has(r.status)); }
  hasLive(serverId) { return this.pending(serverId).length > 0 || this.cancelling.has(serverId); }
  snapshot(serverId) {
    return { records: this.records(serverId).map((record) => ({ ...record })), error: this.errors.get(serverId) || '' };
  }
  check(serverId) {
    if (this.owner.closed) throw new Error('Workbench is closed');
    this.owner.checkServer(serverId);
  }
  save(record, patch) {
    this.check(record.serverId);
    if (!this.owner.data.slurm.includes(record)) throw new Error('Slurm receipt changed. Refresh and retry.');
    const value = { ...record, ...patch, updatedAt: Date.now() };
    this.owner.commitLists({ slurm: this.owner.data.slurm.map((other) => other === record ? value : other) });
    return value;
  }
  remember(serverId, type, value, id = crypto.randomUUID()) {
    for (const [key, item] of this.previews) if (item.expires <= Date.now()) this.previews.delete(key);
    if (this.previews.size >= 64) this.previews.delete(this.previews.keys().next().value);
    this.previews.set(id, { serverId, type, value, identity: this.owner.resourceIdentity(serverId), expires: Date.now() + (type === 'submit' ? 600000 : 60000) });
    return id;
  }
  consume(serverId, id, type) {
    const preview = this.previews.get(id);
    if (!preview || preview.type !== type || preview.serverId !== serverId || preview.expires <= Date.now() ||
        preview.identity !== this.owner.resourceIdentity(serverId)) throw new Error('Preview expired. Review the job again.');
    this.previews.delete(id);
    return preview.value;
  }
  preview(serverId, raw) {
    const draft = require('./generated/schema.js').slurmFormSchema.parse(raw);
    const id = crypto.randomUUID();
    const { command, script } = scriptFor(draft, id);
    this.remember(serverId, 'submit', { command, name: draft.name }, id);
    return { id, script };
  }
  async submit(serverId, id) {
    const previous = this.records(serverId).find((r) => r.id === id);
    if (previous) return { ...previous };
    if (this.pending(serverId).length >= 100) throw new Error('Too many active Slurm submissions');
    const preview = this.consume(serverId, id, 'submit');
    const now = Date.now();
    const record = { id, serverId, name: preview.name, createdAt: now, updatedAt: now, status: 'submitting' };
    const records = this.owner.data.slurm.slice();
    if (records.length >= 2000) {
      const index = records.findLastIndex((item) => terminal.has(item.status));
      if (index < 0) throw new Error('Slurm history is full');
      records.splice(index, 1);
    }
    this.owner.commitLists({ slurm: [record, ...records] });
    let result;
    this.submitting.add(id);
    try { result = submission(await this.owner.exec(serverId, preview.command, 30000)); }
    catch (error) { result = { status: 'unknown', error: message(error) }; }
    finally { this.submitting.delete(id); }
    try { return { ...this.save(record, result) }; }
    catch (error) {
      // The launch may already have succeeded. Retain the exact acknowledgement
      // in memory until the next flush, never put the preview back into circulation.
      if (!this.owner.closed && this.owner.data.slurm.includes(record)) Object.assign(record, result, { stateError: message(error) });
      throw error;
    }
  }

  async active(serverId) {
    return parseRows(await this.owner.exec(serverId, activeCommand));
  }
  async reviewCancel(serverId, id) {
    if (typeof id !== 'string' || !jobId.test(id)) throw new Error('Only a single numerical job ID can be cancelled');
    const identity = this.owner.resourceIdentity(serverId);
    const { rows } = await this.active(serverId);
    const matches = rows.filter((row) => row.jobId === id);
    if (matches.length !== 1 || this.owner.resourceIdentity(serverId) !== identity) throw new Error('Active job not found for this account');
    const row = matches[0];
    const token = this.remember(serverId, 'cancel', row);
    return { token, owner: row.owner, name: row.name, submitted: row.submitted, jobId: id };
  }
  async cancel(serverId, token) {
    if (this.cancelling.has(serverId)) throw new Error('Cancellation already in progress');
    const reviewed = this.consume(serverId, token, 'cancel');
    this.cancelling.add(serverId);
    try {
      const { rows } = await this.active(serverId);
      this.check(serverId);
      const matches = rows.filter((row) => row.jobId === reviewed.jobId);
      const row = matches[0];
      if (matches.length !== 1 || row.owner !== reviewed.owner || row.name !== reviewed.name ||
          row.submitted !== reviewed.submitted || row.comment !== reviewed.comment) throw new Error('Job changed. Review the job again.');
      const record = this.pending(serverId).find((item) => match(item, row, false));
      const saved = record && this.save(record, { ...observed(row), cancellation: 'requested' });
      try {
        await this.owner.exec(serverId, commandEnv + 'test "$owner" = ' + quote(row.owner) +
          ' && scancel --user="$owner" ' + row.jobId);
      } catch (error) {
        if (saved && !this.owner.closed && this.owner.data.slurm.includes(saved)) {
          this.save(saved, { cancellation: 'unknown', error: message(error) });
        }
        throw new Error(message(error));
      }
      return { jobId: row.jobId, requested: true };
    } finally { this.cancelling.delete(serverId); }
  }
  poll(serverId) {
    if (this.inFlight.has(serverId)) return this.inFlight.get(serverId);
    const operation = this.reconcile(serverId).then(() => this.errors.delete(serverId))
      .catch((error) => this.errors.set(serverId, message(error)))
      .finally(() => this.inFlight.delete(serverId));
    this.inFlight.set(serverId, operation);
    return operation;
  }
  async pollAll() {
    const ids = [...new Set(this.owner.data.slurm.filter((r) => !terminal.has(r.status)).map((r) => r.serverId))];
    const work = async () => { while (!this.owner.closed && ids.length) await this.poll(ids.shift()); };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, work));
  }
  async reconcile(serverId) {
    this.check(serverId);
    const records = this.pending(serverId).filter((r) => !this.submitting.has(r.id));
    if (!records.length || this.cancelling.has(serverId)) return;
    const updates = new Map(), missing = [];
    const active = await this.active(serverId);
    const observe = (record, rows, history) => {
      const matches = rows.filter((row) => match(record, row, history));
      if (matches.length === 1) updates.set(record, observed(matches[0]));
      else if (!history && matches.length === 0) missing.push(record);
      else updates.set(record, { status: 'unknown', state: '', error: record.error || '' });
    };
    for (const record of records) observe(record, active.rows, false);
    let accountingError;
    if (missing.length) {
      try {
        const archived = parseRows(await this.owner.exec(serverId, accountingCommand(missing)), true);
        if (archived.owner !== active.owner) throw new Error('Slurm account changed while checking history');
        for (const record of missing) observe(record, archived.rows, true);
      } catch (error) {
        accountingError = error;
        for (const record of missing) updates.set(record, { status: 'unknown', state: '', error: message(error) });
      }
    }
    if (this.owner.closed || this.cancelling.has(serverId)) return;
    let dirty = false;
    const slurm = this.owner.data.slurm.map((record) => {
      const patch = updates.get(record);
      if (!patch || (!record.stateError && !Object.keys(patch).some((key) => record[key] !== patch[key]))) return record;
      dirty = true;
      return { ...record, ...patch, stateError: undefined, updatedAt: Date.now() };
    });
    if (dirty) this.owner.commitLists({ slurm });
    if (accountingError) throw accountingError;
  }
  async request(r) {
    const { serverId } = r;
    this.check(serverId);
    switch (r.operation) {
      case 'slurmPreview': return this.preview(serverId, r.draft);
      case 'slurmSubmit': return this.submit(serverId, r.id);
      case 'slurmCancelReview': return this.reviewCancel(serverId, r.jobId);
      case 'slurmCancel': return this.cancel(serverId, r.token);
      case 'slurmRecords': return this.snapshot(serverId);
      case 'slurmReconcile':
        await this.poll(serverId);
        return this.snapshot(serverId);
      case 'slurmDismiss': {
        const record = this.records(serverId).find((item) => item.id === r.id);
        if (!record || record.status !== 'unknown' || r.confirm !== true || this.cancelling.has(serverId)) throw new Error('Check this receipt again');
        return { ...this.save(record, { status: 'dismissed', error: '' }) };
      }
      default: throw new Error('Unknown Slurm operation');
    }
  }
}

module.exports = { SlurmManager };
