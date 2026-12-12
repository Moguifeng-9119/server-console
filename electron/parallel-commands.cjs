const { randomUUID } = require('node:crypto');
const lang = require('./lang.cjs');
const { redactText } = require('./redaction.cjs');

const outputLimit = 128 * 1024;

function outcome(result) {
  const code = Number.isInteger(result.code) ? result.code : null;
  const signal = result.signal || null;
  const status = signal ? 'failed' : code === null ? 'unknown' : code === 0 ? 'succeeded' : 'failed';
  return { code, signal, status };
}

async function quickCommand(connection, cmd) {
  const command = String(cmd || '').trim();
  if (!command) return { ok: false, error: lang.t('commandEmpty') };
  const result = await connection.exec(command, 30000);
  const { code, signal, status } = outcome(result);
  const data = { stdout: result.stdout, stderr: result.stderr, code, signal };
  if (status === 'succeeded') return { ok: true, data };
  const error = signal ? lang.t('parallel.signal', { signal })
    : code === null ? lang.t('commandUnknown') : lang.t('parallel.exit', { code });
  return { ok: false, error, data };
}

// Bound both staged and displayed text. Don't split a UTF-16 surrogate pair.
function tail(text, limit) {
  if (text.length <= limit) return text;
  const start = text.length - limit;
  const first = text.charCodeAt(start);
  return text.slice(first >= 0xdc00 && first <= 0xdfff ? start + 1 : start);
}

class ParallelCommands {
  constructor({ getServer, getConnection, record, emit }) {
    this.getServer = getServer;
    this.getConnection = getConnection;
    this.record = record;
    this.emit = emit;
    this.run = null;
  }

  current() {
    if (!this.run) return null;
    const { runId, command, rows, status, revision, historyError, historySkipped } = this.run;
    return { runId, command: historySkipped ? '' : command, status, revision, historyError, historySkipped,
      rows: rows.map(({ view }) => ({ ...view })) };
  }

  hasLive(id) {
    return !!this.run?.rows.some(({ view }) => view.serverId === id && view.status === 'running');
  }

  clear(runId) {
    if (!this.run || runId !== this.run.runId || this.run.status === 'running') return false;
    this.run = null;
    return true;
  }

  start(ids, cmd) {
    if (this.run?.status === 'running') throw new Error(lang.t('parallel.busy'));
    const command = String(cmd || '').trim();
    if (!command) throw new Error(lang.t('commandEmpty'));
    if (!Array.isArray(ids) || !ids.length) throw new Error(lang.t('serverSelect'));
    // Validate all targets before dispatching to any of them.
    const rows = [...new Set(ids)].map(serverId => {
      const server = this.getServer(serverId);
      return { pending: '', view: { serverId, name: server.name || serverId,
        text: '', truncated: false, status: 'running', code: null, signal: null } };
    });
    const run = this.run = {
      runId: randomUUID(), command, rows, remaining: rows.length, status: 'running', revision: 0,
      historyError: false, historySkipped: redactText(command) !== command,
      control: new AbortController(), limit: Math.min(outputLimit, Math.max(2, Math.floor(4 * 1024 * 1024 / rows.length))),
    };
    run.timer = setInterval(() => {
      for (const row of rows) if (row.pending) this.flush(run, row);
    }, 250);
    run.timer.unref?.();
    for (const row of rows) void this.execute(run, row);
    return run.runId;
  }

  async execute(run, row) {
    const { signal } = run.control;
    let result;
    try {
      const connection = await this.getConnection(row.view.serverId);
      if (signal.aborted) return;
      result = outcome(await connection.execStream(run.command, {
        signal,
        onOutput: text => {
          if (signal.aborted || row.view.status !== 'running') return;
          if (row.pending.length + text.length > run.limit) row.view.truncated = true;
          row.pending = tail(row.pending + text, run.limit);
        },
      }));
    } catch (error) {
      result = { status: 'failed', error: String(error?.message || error) };
    }
    if (!signal.aborted) this.finishRow(run, row, result);
  }

  flush(run, row) {
    const { view, pending } = row;
    if (pending.length + view.text.length > run.limit) view.truncated = true;
    view.text = tail(view.text + pending, run.limit);
    row.pending = '';
    this.emit('parallel:data', { ...view, text: pending, retained: view.text.length,
      runId: run.runId, revision: ++run.revision, done: view.status !== 'running' });
  }

  finishRow(run, row, result) {
    if (row.view.status !== 'running') return;
    Object.assign(row.view, result);
    // A short command can finish before the first timer tick.
    this.flush(run, row);
    if (--run.remaining > 0) return;
    clearInterval(run.timer);
    const statuses = new Set(run.rows.map(({ view }) => view.status));
    run.status = run.control.signal.aborted ? 'stopped' : statuses.has('failed') ? 'failed'
      : statuses.has('unknown') ? 'unknown' : 'succeeded';
    if (run.historySkipped) run.command = '';
    else {
      try {
        this.record({ command: run.command, servers: run.rows.map(({ view }) => view.name), source: 'parallel', status: run.status, ok: run.status === 'succeeded' });
      } catch { run.historyError = true; }
    }
    this.emit('parallel:done', { runId: run.runId, revision: ++run.revision, status: run.status,
      historyError: run.historyError, historySkipped: run.historySkipped });
  }

  stop(runId) {
    const run = this.run;
    if (!run || run.runId !== runId || run.status !== 'running') return false;
    run.control.abort();
    for (const row of run.rows) this.finishRow(run, row, { status: 'stopped' });
    return true;
  }
}

module.exports = { ParallelCommands, quickCommand, outputLimit };
