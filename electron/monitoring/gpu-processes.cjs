const { redactText } = require('../redaction.cjs');

// Explicit inspection only. pmon can take a full sampling interval and must
// never block the ordinary GPU, process or system sampling lanes.
function inspectionCommand(ids) {
  const safe = ids.filter((id) => /^[a-z0-9_-]{1,100}$/i.test(id)).slice(0, 500);
  return [
    'export LC_ALL=C',
    'command -v nvidia-smi >/dev/null 2>&1 || exit 127',
    'echo __CARDS__',
    'nvidia-smi --query-gpu=index,uuid --format=csv,noheader,nounits 2>/dev/null || exit 1',
    'echo __PMON__',
    'if nvidia-smi pmon -s u -c 1 2>/dev/null; then echo __PMON_OK__; fi',
    'echo __APPS__',
    'if nvidia-smi --query-compute-apps=gpu_uuid,pid,used_memory --format=csv,noheader,nounits 2>/dev/null; then echo __APPS_OK__; fi',
    'echo __PS__',
    'ps -eo pid=,ppid=,user=,comm= 2>/dev/null || true',
    'echo __TASKS__',
    ...(safe.length ? [
      'for sc_id in ' + safe.join(' ') + '; do',
      '  sc_base="$HOME/.local/state/serverconsole/tasks/$sc_id"',
      '  test ! -f "$sc_base/exit.code" && test -s "$sc_base/runner.pid" && test -s "$sc_base/runner.start" || continue',
      '  read -r sc_pid <"$sc_base/runner.pid" || continue',
      '  read -r sc_start <"$sc_base/runner.start" || continue',
      '  case "$sc_pid:$sc_start" in *[!0-9:]*|:*|*:) continue;; esac',
      '  test "$sc_pid" -gt 1 || continue',
      '  sc_live=$(sed \'s/^.*) //\' /proc/"$sc_pid"/stat 2>/dev/null | awk \'{ print $20 }\')',
      '  printf "%s %s %s %s\\n" "$sc_id" "$sc_pid" "$sc_start" "$sc_live"',
      'done',
    ] : []),
    'echo __DONE__',
  ].join('\n');
}

const asNumber = (value, max = Number.MAX_SAFE_INTEGER) => /^\d+$/.test(value) && Number(value) <= max ? Number(value) : null;

function parseInspection(raw, tasks, at) {
  if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('GPU inspection output is too large');
  const groups = new Map();
  let group;
  for (const row of raw.split(/\r?\n/)) {
    if (/^__(?:CARDS|PMON|PMON_OK|APPS|APPS_OK|PS|TASKS|DONE)__$/.test(row)) {
      group = [];
      groups.set(row, group);
    } else if (row.trim() && group) group.push(row.trim());
  }
  if (!groups.has('__DONE__')) throw new Error('Incomplete GPU process inspection');
  const cards = new Map(), processes = new Map(), rows = new Map(), roots = new Map();
  for (const line of groups.get('__CARDS__') || []) {
    const [index, uuid] = line.split(/,\s*/);
    if (asNumber(index) != null && uuid) cards.set(uuid, Number(index));
  }
  const indexes = new Set(cards.values());
  if (!indexes.size) throw new Error('GPU identifiers unavailable');
  for (const line of groups.get('__PS__') || []) {
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (match) processes.set(+match[1], { parent: +match[2], user: match[3].slice(0, 128), name: redactText(match[4].slice(0, 256)) });
  }
  const known = new Map(tasks.map((task) => [task.remoteId, task]));
  for (const row of groups.get('__TASKS__') || []) {
    const [id, pid, expected, current] = row.split(/\s+/);
    if (known.has(id) && Number(pid) > 1 && expected === current && /^\d+$/.test(expected)) roots.set(+pid, known.get(id));
  }
  function get(index, pid) {
    const key = index + '/' + pid;
    if (!rows.has(key)) {
      const process = processes.get(pid);
      let cursor = pid, task;
      for (let depth = 0; depth < 256 && cursor > 1; depth++) {
        if (roots.has(cursor)) { task = roots.get(cursor); break; }
        cursor = processes.get(cursor)?.parent;
      }
      rows.set(key, { index, pid, user: process?.user || null, name: process?.name || null, memMb: null, sm: null, bandwidth: null,
        runId: task?.remoteId || null, run: task ? redactText(task.name || task.remoteId) : null });
    }
    return rows.get(key);
  }
  let pmon = false, apps = groups.has('__APPS_OK__');
  if (groups.has('__PMON_OK__')) {
    const lines = groups.get('__PMON__') || [];
    const header = lines.find((line) => /^#\s*gpu\s+pid\s+/i.test(line))?.replace(/^#\s*/, '').toLowerCase().split(/\s+/);
    if (header?.includes('sm')) {
      for (const line of lines) {
        if (line.startsWith('#')) continue;
        const fields = line.split(/\s+/);
        const index = asNumber(fields[0]), pid = asNumber(fields[1]);
        if (!indexes.has(index) || (!pid && fields[1] !== '-')) continue;
        pmon = true;
        if (!pid) continue;
        const value = get(index, pid);
        value.sm = asNumber(fields[header.indexOf('sm')], 100);
        value.bandwidth = asNumber(fields[header.indexOf('mem')], 100);
      }
    }
  }
  if (apps) for (const line of groups.get('__APPS__') || []) {
    const [uuid, pid, memory] = line.split(/,\s*/);
    if (!cards.has(uuid) || !asNumber(pid)) { apps = false; continue; }
    get(cards.get(uuid), Number(pid)).memMb = asNumber(memory);
  }
  if (rows.size > 5000) throw new Error('Too many GPU processes to display');
  return { at, pmon, apps, rows: [...rows.values()].sort((a, b) => a.index - b.index || a.pid - b.pid) };
}

const pending = new WeakMap();
async function inspect(manager, serverId) {
  const connection = await manager.server(serverId);
  if (pending.has(connection)) return pending.get(connection);
  const tasks = manager.data.tasks.filter((task) => task.serverId === serverId && task.remoteId && !task.runDeleted && ['running', 'starting', 'unknown'].includes(task.status));
  const operation = manager.exec(serverId, inspectionCommand(tasks.map((task) => task.remoteId)), 10000)
    .then((raw) => parseInspection(raw, tasks, Date.now())).finally(() => pending.delete(connection));
  pending.set(connection, operation);
  return operation;
}
module.exports = { inspect, parseInspection, inspectionCommand };
