import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { ParallelCommands, quickCommand, outputLimit } from '../electron/parallel-commands.cjs';
import { Connection } from '../electron/ssh.cjs';

function fixture(execStream, record = vi.fn()) {
  const events = [];
  const commands = new ParallelCommands({
    getServer: (id) => {
      if (!['a', 'b'].includes(id)) throw new Error('missing server');
      return { id, name: 'server-' + id };
    },
    getConnection: async (id) => ({ execStream: (cmd, options) => execStream(id, options, cmd) }),
    record, emit: (channel, payload) => events.push([channel, structuredClone(payload)]),
  });
  const done = () => events.filter(([channel]) => channel === 'parallel:done');
  return { commands, events, record, done };
}

describe('quick commands', () => {
  it.each([
    [0, undefined, true], [0, 'TERM', false], [7, undefined, false], [undefined, undefined, false],
  ])('checks exit code %s and signal %s while keeping both streams', async (code, signal, ok) => {
    const result = await quickCommand({ exec: async () => ({ stdout: 'info', stderr: 'diagnostic', code, signal }) }, 'test');
    expect(result).toMatchObject({ ok, data: { stdout: 'info', stderr: 'diagnostic', code: code ?? null, signal: signal ?? null } });
    if (!ok) expect(result.error).toBeTruthy();
  });
});

describe('parallel commands', () => {
  it('delivers short mixed output before done and only records confirmed success', async () => {
    const { commands, events, done, record } = fixture(async (id, { onOutput }) => {
      onOutput('line\n'); onOutput('warning\n'); onOutput('last');
      return { code: id === 'a' ? 0 : 7 };
    });
    const runId = commands.start(['a','a','b'], 'status');
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(events.filter(([type]) => type === 'parallel:data').map(([, d]) =>
      [d.runId,d.serverId,d.text,d.done,d.status,d.code])).toEqual([
      [runId,'a','line\nwarning\nlast',true,'succeeded',0], [runId,'b','line\nwarning\nlast',true,'failed',7],
    ]);
    expect(events.at(-1)[0]).toBe('parallel:done');
    expect(record).toHaveBeenCalledExactlyOnceWith({ command:'status', servers:['server-a','server-b'], source:'parallel', ok:false, status:'failed' });
    expect(commands.current().rows.map(r=>r.text)).toEqual(['line\nwarning\nlast','line\nwarning\nlast']);
    expect(commands.hasLive('b')).toBe(false);
  });
  it('marks missing status and signalled exits as failures', async () => {
    const { commands, done, record } = fixture(async (id) => id === 'a' ? {} : { code:0, signal:'TERM' });
    commands.start(['a','b'],'status');
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(commands.current().rows).toMatchObject([{status:'unknown',code:null},{status:'failed',signal:'TERM'}]);
    expect(record.mock.calls[0][0].ok).toBe(false);
  });
  it('keeps an unknown exit distinct from a proven failure in history', async () => {
    const { commands, done, record } = fixture(async () => ({}));
    commands.start(['a'], 'status');
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(commands.current().status).toBe('unknown');
    expect(record.mock.calls[0][0]).toMatchObject({ ok: false, status: 'unknown' });
  });
  it('rejects missing targets before dispatching and never starts twice', async () => {
    const exec = vi.fn(async () => ({code:0}));
    const { commands, done } = fixture(exec);
    expect(() => commands.start(['a','missing'],'test')).toThrow();
    expect(() => commands.start([], 'test')).toThrow();
    expect(() => commands.start(['a'], '  ')).toThrow();
    expect(exec).not.toHaveBeenCalled();
    const id = commands.start(['a'],'test');
    expect(commands.hasLive('a')).toBe(true);
    expect(() => commands.start(['b'],'test')).toThrow();
    expect(commands.stop('other')).toBe(false);
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(commands.stop(id)).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it('never dispatches a cancelled target after a pending connection resolves', async () => {
    const execStream = vi.fn();
    const { commands, done, record } = fixture(execStream);
    let release;
    commands.getConnection = () => new Promise(resolve => { release = resolve; });
    const id = commands.start(['a'],'slow');
    expect(commands.stop(id)).toBe(true);
    expect(commands.stop(id)).toBe(false);
    release({execStream});
    await new Promise(resolve => setImmediate(resolve));
    expect(execStream).not.toHaveBeenCalled();
    expect(commands.current().status).toBe('stopped');
    expect(done()).toHaveLength(1);
    expect(record.mock.calls[0][0].ok).toBe(false);
  });
  it('retains output at stop, closes one stream once and ignores a late reply after the next start', async () => {
    const closed = vi.fn();
    let resolveFirst, late;
    const { commands, done, events, record }=fixture(async (_id, {onOutput, signal}, cmd) => {
      if(cmd==='second'){onOutput('new');return {code:0};}
      signal.addEventListener('abort', closed, { once:true }); onOutput('partial'); late=onOutput;
      return new Promise(resolve=>{resolveFirst=resolve;});
    });
    const id=commands.start(['a'],'first');
    await vi.waitFor(()=>expect(late).toBeDefined());
    expect(commands.stop(id)).toBe(true);
    expect(commands.current().rows[0]).toMatchObject({text:'partial',status:'stopped'});
    expect(closed).toHaveBeenCalledTimes(1);
    commands.start(['a'],'second');
    late('must be ignored'); resolveFirst({code:0});
    await vi.waitFor(()=>expect(done()).toHaveLength(2));
    expect(commands.current().rows[0]).toMatchObject({text:'new',status:'succeeded'});
    expect(events.filter(([type])=>type==='parallel:data')).toHaveLength(2);
    expect(record.mock.calls.map(([row])=>row.ok)).toEqual([false,true]);
    expect(record.mock.calls.map(([row])=>row.status)).toEqual(['stopped','succeeded']);
  });
  it('retains bounded output and reports a history write failure separately', async () => {
    const {commands,done}=fixture(async (_id,{onOutput})=>{
      onOutput('a'.repeat(outputLimit+1));onOutput('末尾');return {code:0};
    },()=>{throw new Error('write failed');});
    commands.start(['a'],'large');
    await vi.waitFor(()=>expect(done()).toHaveLength(1));
    const snapshot=commands.current();
    expect(snapshot).toMatchObject({status:'succeeded',historyError:true});
    expect(snapshot.rows[0].truncated).toBe(true);
    expect(snapshot.rows[0].text.length).toBeLessThanOrEqual(outputLimit);
    expect(snapshot.rows[0].text.endsWith('末尾')).toBe(true);
  });
  it('keeps a credential-bearing command out of history and the restored command line', async () => {
    const { commands, done, record } = fixture(async () => ({ code: 0 }));
    const id = commands.start(['a'], 'example --token placeholder');
    expect(commands.clear(id)).toBe(false);
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(record).not.toHaveBeenCalled();
    expect(commands.current()).toMatchObject({ command: '', historySkipped: true });
    expect(commands.clear('stale')).toBe(false);
    expect(commands.clear(id)).toBe(true);
    expect(commands.current()).toBeNull();
  });
  it('keeps a completed target intact while stopping the other', async () => {
    const { commands, events, record, done } = fixture(async (id, {signal}) => {
      if (id === 'b') await new Promise(resolve => signal.addEventListener('abort', resolve));
      return { code: 0 };
    });
    const id = commands.start(['a','b'], 'one late host');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    commands.stop(id);
    await new Promise(resolve => setImmediate(resolve));
    expect(done()).toHaveLength(1);
    expect(commands.current().rows.map(row => row.status)).toEqual(['succeeded','stopped']);
    expect(record.mock.calls[0][0].ok).toBe(false);
  });
  it('drains live output once per interval and sends only the final suffix at completion', async () => {
    vi.useFakeTimers();
    try {
      const {commands,events}=fixture(async (_id,{onOutput})=>{
        onOutput('start');
        await new Promise(resolve=>setTimeout(resolve,400));
        onOutput('end');return {code:0};
      });
      commands.start(['a'],'streaming');
      await vi.advanceTimersByTimeAsync(260);
      expect(commands.current().rows[0].text).toBe('start');
      await vi.advanceTimersByTimeAsync(500);
      expect(events.filter(([type])=>type==='parallel:data').map(([,e])=>e.text)).toEqual(['start','end']);
      expect(commands.current().rows[0].text).toBe('startend');
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('shows a transport failure without discarding earlier data', async () => {
    const { commands, done }=fixture(async (_id,{onOutput})=>{onOutput('ready');throw new Error('disconnected');});
    commands.start(['a'],'stream');
    await vi.waitFor(()=>expect(done()).toHaveLength(1));
    expect(commands.current().rows).toMatchObject([{status:'failed',text:'ready',error:'disconnected'}]);
  });
});

describe('stream cancellation and UTF-8 forwarding',()=>{
  it('cancels while the SSH handshake is pending and never starts the command',async()=>{
    const conn=new Connection({}),exec=vi.fn(),control=new AbortController();
    let ready; conn.connect=()=>new Promise(resolve=>{ready=resolve;});conn.client={exec};
    const pending=conn.execStream('test',{signal:control.signal});control.abort();ready();
    await expect(pending).rejects.toThrow();
    expect(exec).not.toHaveBeenCalled();
  });
  it('closes a late channel without processing its data',async()=>{
    const conn=new Connection({}),control=new AbortController(),onOutput=vi.fn();
    let reply;conn.connect=async()=>{};conn.client={exec:(_cmd,cb)=>{reply=cb;}};
    const pending=conn.execStream('test',{signal:control.signal,onOutput});
    await vi.waitFor(()=>expect(reply).toBeDefined());control.abort();
    await expect(pending).rejects.toThrow();
    const stream=new EventEmitter();stream.close=vi.fn();reply(null,stream);
    expect(stream.close).toHaveBeenCalledTimes(1);expect(onOutput).not.toHaveBeenCalled();
  });
  it('emits decoded output in arrival order including stderr and unterminated lines',async()=>{
    const conn=new Connection({}),stream=new EventEmitter();stream.stderr=new EventEmitter();stream.close=vi.fn();
    conn.connect=async()=>{};conn.client={exec:(_cmd,cb)=>{cb(null,stream);queueMicrotask(()=>{
      const bytes=Buffer.from('中文');stream.emit('data',bytes.subarray(0,2));stream.emit('data',bytes.subarray(2));
      stream.stderr.emit('data',Buffer.from('err\n'));stream.emit('data',Buffer.from('tail'));stream.emit('close',7);
    });}};
    const chunks=[];
    const result=await conn.execStream('test',{onOutput:text=>chunks.push(text)});
    expect(chunks.join('')).toBe('中文err\ntail');
    expect(result).toMatchObject({stdout:'中文tail',stderr:'err\n',code:7});
  });
});
