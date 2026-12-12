const { StateFile, records, strings } = require('./state-file.cjs');
const outcomes = new Set(['succeeded', 'failed', 'stopped', 'unknown']);

// 跨服务器命令历史：并行命令执行后追加记录（FIFO，上限 200 条），供 UI 搜索回填
class CommandHistory {
  constructor({ file, cap = 200, now = Date.now }) {
    this.file = file; this.cap = cap; this.now = now;
    this.stateFile = new StateFile(file);
    this.entries = [];
  }
  init() {
    this.entries = this.stateFile.load((items) => records(items) &&
      items.every((item) => typeof item.command === 'string' && strings(item.servers))) || [];
    return this;
  }
  persist(entries) { this.stateFile.write(entries); this.entries = entries; }
  list(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const filtered = q ? this.entries.filter((e) => (e.command + ' ' + (e.servers || []).join(' ')).toLowerCase().includes(q)) : this.entries;
    return filtered.slice(0, 50);
  }
  record({ command, servers = [], source = 'parallel', ok = true, status }) {
    const text = String(command || '').trim();
    if (!text) return;
    const next = this.entries.filter(e => e.command !== text || e.truncated ||
      e.servers.length !== servers.length || !e.servers.every((server, index) => server === servers[index]));
    const result = outcomes.has(status) ? status : ok ? 'succeeded' : 'failed';
    const at = this.now();
    next.unshift({
      id: 'ch_' + at.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      at, command: text.slice(0, 4096), truncated: text.length > 4096, servers: servers.slice(0, 32),
      source, ok: result === 'succeeded', status: result,
    });
    this.persist(next.slice(0, this.cap));
  }
  remove(id) { this.persist(this.entries.filter((e) => e.id !== id)); return true; }
  clear() { this.persist([]); return true; }
}

module.exports = { CommandHistory };
