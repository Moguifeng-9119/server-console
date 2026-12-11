import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { RateController } from '../electron/monitoring/rate-controller.cjs';
import { TieredScheduler } from '../electron/monitoring/scheduler.cjs';
import { StreamChannel } from '../electron/monitoring/stream-channel.cjs';

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const gpu = (i, util) => i + ', GPU-' + i + ', Demo, ' + util + ', 1200, 81920, 47, 120, 52\n';
afterEach(() => vi.useRealTimers());

describe('monitor focus, transport and reconnects', () => {
  it('removes the background rate cap immediately while retaining congestion backoff', () => {
    let now = 0;
    const controller = new RateController({ desiredHz: 5, minHz: .1, now: () => now });
    controller.setDesiredHz(.2);
    expect(controller.getIntervalMs()).toBe(5000);
    controller.setDesiredHz(5);
    expect(controller.getIntervalMs()).toBe(200);
    controller.observePressure({ timeout: true });
    controller.setDesiredHz(.2);
    controller.setDesiredHz(5);
    expect(controller.getIntervalMs()).toBe(5000);
    now += 11000;
    expect(controller.observePressure().effectiveHz).toBe(.7);
  });

  it('reports a single SSH loss even if reconnect is backed off without a pending lane', () => {
    const cfg = { id: 'a' }, statuses = [];
    const conn = { status: 'online', generation: 1, isBackedOff: () => conn.status !== 'online' };
    const scheduler = new TieredScheduler({ configs: () => [cfg], getConnection: () => conn, onStatus: (row) => statuses.push(row), onSnapshot() {} });
    const state = scheduler.getState(cfg.id, conn);
    state.cfg = cfg; scheduler.publish(cfg, state, 'gpu');
    conn.status = 'offline'; conn.generation++;
    scheduler.tick(); scheduler.tick();
    expect(statuses).toEqual([expect.objectContaining({ id: 'a', status: 'offline', lane: 'ssh' })]);
    expect(scheduler.serverStates.has(cfg.id)).toBe(false);
    scheduler.stop();
  });

  it('replaces a background channel on foreground restore and rejects old callbacks and slow polls', async () => {
    const cfg = { id: 'a' }, commands = [], samples = [];
    let now = 10000, release;
    const conn = { status: 'online', generation: 1, connect: async () => {}, client: { exec: (cmd, cb) => {
      commands.push(cmd); const stream = new EventEmitter(); stream.close = () => stream.emit('close'); cb(null, stream);
    } }, exec: () => new Promise((resolve) => { release = resolve; }) };
    const scheduler = new TieredScheduler({ configs: () => [cfg], getConnection: () => conn, interval: () => 200, now: () => now,
      onObservation: (value) => samples.push(value), onSnapshot() {} });
    const state = scheduler.getState('a', conn);
    state.caps = { hasNvidiaSmi: true }; state.lastMetadataAt = now;
    scheduler.lastRun.set('a:system', now); scheduler.lastRun.set('a:processes', now);
    scheduler.setHidden(true); await settle();
    const old = state.stream;
    now += 250; scheduler.setHidden(false); await settle();
    expect(commands[0]).toContain('-lms 5000'); expect(commands[1]).toContain('-lms 200 ');
    expect(old.active).toBe(false);
    old.onGpus([{ index: 0, uuid: 'GPU-0', util: 1 }]);
    expect(samples).toHaveLength(0);
    now += 50; state.stream.stream.emit('data', Buffer.from(gpu(0, 76) + gpu(1, 82)));
    expect(samples).toHaveLength(1);
    expect(state.gpus.map((g) => g.util)).toEqual([76, 82]);
    now += 20; release({ stdout: gpu(0, 11) }); await settle();
    expect(state.gpus.map((g) => g.util)).toEqual([76, 82]);
    scheduler.stop();
  });

  it('bounds opening time and closes a late SSH channel without attaching it', async () => {
    vi.useFakeTimers();
    let opened;
    const errors = [], late = { close: vi.fn() };
    const channel = new StreamChannel({ connection: { connect: async () => {}, client: { exec: (_, cb) => { opened = cb; } } },
      idleTimeoutMs: 100, onError: (e) => errors.push(e.message) });
    const pending = channel.start(); await settle();
    await vi.advanceTimersByTimeAsync(120); await pending;
    opened(null, late);
    expect(late.close).toHaveBeenCalledOnce();
    expect(channel.active).toBe(false);
    expect(errors).toEqual(['GPU stream open timeout']);
  });
});
