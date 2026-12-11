const { Worker } = require('node:worker_threads');
const path = require('node:path');

class HistoryStore {
  constructor(directory, onError = (_error) => {}) {
    this.worker = new Worker(path.join(__dirname, 'history-worker.cjs'), { workerData: { directory } });
    this.pending = new Map();
    this.sequence = 0;
    this.closed = false;
    this.failure = null;
    this.worker.on('message', (message) => {
      if (message.maintenanceError) { onError(new Error(message.maintenanceError)); return; }
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      if (message.error) call.reject(Object.assign(new Error(message.error), { code: message.code })); else call.resolve(message.data);
    });
    const failed = (error) => {
      this.failure = error;
      for (const p of this.pending.values()) p.reject(error);
      this.pending.clear(); onError(error);
    };
    this.worker.on('error', failed);
    this.worker.on('exit', (code) => {
      if (!this.failure && (!this.closed || this.pending.size)) failed(new Error(`History worker exited (${code})`));
    });
  }
  request(method, payload = undefined) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.reject(new Error('History storage is closed'));
    if (this.pending.size >= 256 && method !== 'close') return Promise.reject(new Error('History storage backlog exceeded'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.pending.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, method, payload }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  async close() {
    if (!this.closing) {
      const request = this.request('close'); this.closed = true;
      this.closing = request.finally(() => this.worker.terminate());
    }
    await this.closing;
  }
}
module.exports = { HistoryStore };
