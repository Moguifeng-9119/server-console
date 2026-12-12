const final = (task) => task.status === 'stopped' ||
  (['succeeded', 'failed'].includes(task.status) && Number.isInteger(task.exitCode));
const live = (task) => !!task?.remoteId && !final(task);
const empty = (serverId) => ({ serverId, ids: [], paused: true, stopOnFailure: true, revision: 0, reason: '' });

class TaskQueue {
  constructor(workbench) {
    this.owner = workbench;
    this.inFlight = new Map();
    this.errors = new Map();
    this.launching = new Set();
  }
  get(serverId) {
    return this.owner.data.queues.find((q) => q.serverId === serverId) || empty(serverId);
  }
  contains(id) { return this.owner.data.queues.some((q) => q.ids.includes(id)); }
  hasLive(serverId) { return !!this.get(serverId).ids.length; }
  check(serverId) {
    if (this.owner.closed || !this.owner.getServers().some((s) => s.id === serverId)) throw new Error('Queue server unavailable');
  }
  list(serverId) {
    this.check(serverId);
    const queue = this.get(serverId);
    return { ...queue, ids: [...queue.ids], busy: this.launching.has(serverId), error: this.errors.get(serverId) || '' };
  }
  commit(queue, changes) {
    const { serverId } = queue;
    this.check(serverId);
    if (this.get(serverId).revision !== queue.revision) throw new Error('Queue changed. Refresh and try again.');
    const value = { ...queue, ...changes, revision: queue.revision + 1 };
    if (!value.ids.length) value.paused = true;
    this.owner.commitLists({ queues: [...this.owner.data.queues.filter((item) => item.serverId !== serverId), value] });
    this.errors.delete(serverId);
    return value;
  }
  change({ serverId, revision, action, id, ids, stopOnFailure }) {
    this.check(serverId);
    const queue = this.get(serverId);
    if (revision !== queue.revision) throw new Error('Queue changed. Refresh and try again.');
    if (this.launching.has(serverId) && action !== 'pause') throw new Error('Task launch in progress');
    if (action === 'add') {
      const selected = ids || [id];
      if (!Array.isArray(selected) || selected.length < 1 || selected.length + queue.ids.length > 500 ||
          new Set(selected).size !== selected.length) throw new Error('Invalid queue selection');
      for (const [i, item] of selected.entries()) {
        const task = this.owner.task(item);
        const barrier = !queue.ids.length && i === 0 && live(task);
        if (task.pendingLaunch || task.serverId !== serverId || this.contains(item) || task.schedule?.enabled ||
            this.owner.running.has(task.id) || this.owner.stopping.has(task.id) ||
            (!barrier && (task.remoteId || task.status !== 'saved'))) throw new Error('Task is not available for this queue');
      }
      this.commit(queue, { ids: [...queue.ids, ...selected] });
    } else if (action === 'remove' || action === 'up' || action === 'down') {
      const items = [...queue.ids], index = items.indexOf(id);
      if (index < 0) throw new Error('Task is no longer queued');
      const current = this.owner.task(id);
      if (action === 'remove') {
        if (current.remoteId && !queue.paused) throw new Error('Pause before detaching a live task');
        items.splice(index, 1);
      } else {
        const target = index + (action === 'up' ? -1 : 1);
        if (target < 0 || target >= items.length || current.remoteId || this.owner.task(items[target]).remoteId) {
          throw new Error('Only waiting tasks can be reordered');
        }
        [items[index], items[target]] = [items[target], items[index]];
      }
      this.commit(queue, { ids: items });
    } else if (action === 'policy' && typeof stopOnFailure === 'boolean') {
      this.commit(queue, { stopOnFailure });
    } else if (action === 'pause' || action === 'run') {
      if (action === 'run' && !queue.ids.length) throw new Error('Queue is empty');
      this.commit(queue, { paused: action === 'pause', reason: '' });
    } else throw new Error('Unknown queue operation');
    if (action === 'run') void this.tick(serverId);
    return this.list(serverId);
  }
  tick(serverId) {
    const previous = this.inFlight.get(serverId);
    if (previous) return previous;
    const operation = this.advance(serverId).catch((err) => {
      if (!this.owner.closed) this.errors.set(serverId, String(err.message || err).slice(0, 500));
    }).finally(() => this.inFlight.delete(serverId));
    this.inFlight.set(serverId, operation);
    return operation;
  }
  async tickAll() {
    if (this.owner.closed) return;
    const servers = this.owner.data.queues.filter((q) => !q.paused && q.ids.length).map((q) => q.serverId);
    const drain = async () => { while (servers.length && !this.owner.closed) await this.tick(servers.shift()); };
    await Promise.all(Array.from({ length: Math.min(4, servers.length) }, drain));
  }
  async advance(serverId) {
    this.check(serverId);
    let queue = this.get(serverId);
    if (queue.paused || !queue.ids.length) return;
    let task = this.owner.task(queue.ids[0]);
    if (task.serverId !== serverId) throw new Error('Queue host mismatch');
    if (task.pendingLaunch) return;
    if (task.remoteId) {
      if (this.owner.running.has(task.id) || this.owner.stopping.has(task.id)) return;
      if (!final(task) || task.completionPending || task.stateError || task.runError) await this.owner.taskStatus(task.id);
      if (this.owner.closed || this.get(serverId) !== queue || this.owner.task(task.id) !== task ||
          this.owner.stopping.has(task.id) || this.owner.running.has(task.id)) return;
      this.errors.delete(serverId);
      if (!final(task)) return;
      if (task.runError || task.stateError || task.completionPending) throw new Error(task.runError || task.stateError || 'Saving completion');
      const paused = task.status === 'stopped' || (queue.stopOnFailure && task.status === 'failed');
      queue = this.commit(queue, { ids: queue.ids.slice(1), paused, reason: paused ? task.status : '' });
      if (queue.paused || !queue.ids.length) return;
      task = this.owner.task(queue.ids[0]);
    }
    if (task.serverId !== serverId || task.pendingLaunch || task.remoteId || task.schedule?.enabled || task.status !== 'saved') {
      throw new Error('Invalid queue head');
    }
    this.launching.add(serverId);
    try {
      // startTask commits a unique remoteId before issuing its one launch command.
      // If the acknowledgement is lost, future ticks only probe this same ID.
      await this.owner.startTask(task.id, null, queue);
      this.errors.delete(serverId);
    } catch (error) {
      if (!this.owner.closed && !this.owner.task(task.id).remoteId && this.get(serverId) === queue) {
        this.commit(queue, { paused: true, reason: 'launch' });
      }
      throw error;
    } finally { this.launching.delete(serverId); }
  }
}
module.exports = { TaskQueue };
