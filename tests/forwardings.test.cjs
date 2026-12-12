import {describe, it, expect} from 'vitest';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {ForwardingManager} from '../electron/forwardings.cjs';

const listen = (server) => new Promise((resolve, reject) => {server.once('error', reject);server.listen(0, '127.0.0.1', () => resolve(server.address().port));});
async function fixture(run) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-forward-test-'));
  const sockets=new Set();
  const echo=net.createServer((socket)=>{sockets.add(socket);socket.on('error',()=>{});socket.pipe(socket);});
  const remotePort=await listen(echo), reserve=net.createServer();
  const localPort=await listen(reserve);await new Promise(resolve=>reserve.close(resolve));
  const getConn = async () => ({
    connect: async () => {},
    client: {forwardOut: (_source, _port, host, port, cb) => {
      const stream = net.connect(port, host); sockets.add(stream);
      stream.once('connect', () => cb(null, stream)); stream.once('error', cb);
    }},
  });
  const manager = new ForwardingManager({dataDir: dir, getConn});
  try {await run({manager,remotePort,localPort,sockets});}
  finally {for(const socket of sockets)socket.destroy();for(const id of [...manager.servers.keys()])await manager.stop(id);await new Promise(resolve=>echo.close(resolve));if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('sc-forward-test-'))fs.rmSync(dir,{recursive:true,force:true});}
}
async function openAndEcho(port,sockets) {
  const socket=net.connect(port,'127.0.0.1');sockets.add(socket);
  await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
  const result=new Promise((resolve,reject)=>{socket.once('data',resolve);socket.once('error',reject);});
  socket.write('forwarding fixture');expect((await result).toString()).toBe('forwarding fixture');return socket;
}
describe('forwarding lifecycle',()=>{
  it('restores a manual stop after restart and persists a later explicit start', async () => fixture(async ({manager,remotePort,localPort}) => {
    const id = await manager.upsert({serverId:'fixture',localPort,remotePort,enabled:true});
    await manager.stop(id);
    const restored = new ForwardingManager({dataDir:manager.dataDir,getConn:manager.getConn});
    try {
      await restored.startAll();
      expect(restored.list()[0]).toMatchObject({id,enabled:false,status:'stopped'});
      expect(restored.servers.size).toBe(0);
      await restored.start(restored.list()[0]);
      expect(restored.list()[0]).toMatchObject({id,enabled:true,status:'listening'});
      expect(JSON.parse(fs.readFileSync(path.join(manager.dataDir,'forwardings.json'),'utf8'))[0].enabled).toBe(true);
    } finally { await restored.stop(id); }
  }));
  it('keeps failed starts visible, rejects duplicate rules and never rounds a fractional port', async () => fixture(async ({manager,remotePort,localPort}) => {
    const rule = {serverId:'fixture',localPort,remotePort,enabled:true};
    await expect(manager.upsert({...rule,localPort:1.5})).rejects.toThrow();
    await expect(manager.upsert({...rule,remotePort:3.2})).rejects.toThrow();
    await expect(manager.upsert({...rule,remoteHost:'bad\nhost'})).rejects.toThrow();
    expect(manager.list()).toEqual([]);
    manager.getConn = async () => { throw new Error('fixture offline'); };
    await expect(manager.upsert(rule)).rejects.toThrow('fixture offline');
    expect(manager.list()).toMatchObject([{status:'error',error:'fixture offline',enabled:false}]);
    await expect(manager.upsert(rule)).rejects.toThrow();
    expect(manager.list()).toHaveLength(1);
  }));
  it('does not enable a new rule if the local port is already occupied', async () => fixture(async ({manager,remotePort}) => {
    await expect(manager.upsert({serverId:'fixture',localPort:remotePort,remotePort,enabled:true})).rejects.toMatchObject({code:'EADDRINUSE'});
    expect(manager.list()).toMatchObject([{status:'error',enabled:false}]);
    expect(manager.servers.size).toBe(0);
    const restored = new ForwardingManager({dataDir:manager.dataDir,getConn:manager.getConn});
    await restored.startAll();
    expect(restored.list()).toMatchObject([{status:'stopped',enabled:false}]);
  }));
  it('allows stopping automatic retries after a failed restore', async () => fixture(async ({manager,localPort,remotePort}) => {
    const id = await manager.upsert({serverId:'fixture',localPort,remotePort,enabled:true});
    const restored = new ForwardingManager({dataDir:manager.dataDir,getConn:async()=>{throw new Error('offline');}});
    await restored.startAll();
    expect(restored.list()).toMatchObject([{status:'error',enabled:true,error:'offline'}]);
    await restored.stop(id);
    const next = new ForwardingManager({dataDir:manager.dataDir,getConn:manager.getConn});
    await next.startAll();
    expect(next.list()).toMatchObject([{status:'stopped',enabled:false}]);
  }));
  it('shares one close listener across tunnels on the same SSH client', async () => fixture(async ({manager,remotePort,localPort}) => {
    const conn = await manager.getConn();
    conn.client = Object.assign(new EventEmitter(),conn.client);
    manager.getConn = async () => conn;
    await manager.upsert({serverId:'fixture',remotePort,localPort,enabled:true});
    const spare = net.createServer();
    const other = await listen(spare);
    await new Promise(resolve=>spare.close(resolve));
    await manager.upsert({serverId:'fixture',remotePort,localPort:other,enabled:true});
    expect(conn.client.listenerCount('close')).toBe(1);
    const closed = [...manager.servers.values()].map(server => new Promise(resolve=>server.once('close',resolve)));
    conn.client.emit('close');
    await Promise.all(closed);
    expect(manager.list().map(rule=>rule.status)).toEqual(['error','error']);
    expect(manager.servers.size).toBe(0);
    expect(conn.client.listenerCount('close')).toBe(0);
  }));
  it('releases local clients when SSH drops and detaches stale close handlers on restart', async () => fixture(async ({manager,remotePort,localPort,sockets}) => {
    const connect = manager.getConn;
    const clients = [];
    manager.getConn = async () => {
      const conn = await connect();
      conn.client = Object.assign(new EventEmitter(),conn.client);clients.push(conn.client);return conn;
    };
    const id=await manager.upsert({serverId:'fixture',localPort,remotePort,enabled:true});
    await manager.start(manager.list()[0]);
    expect(clients[0].listenerCount('close')).toBe(0);
    const socket=await openAndEcho(localPort,sockets);
    const closed=new Promise(resolve=>socket.once('close',resolve));
    clients[0].emit('close');
    expect(manager.list()[0].status).toBe('listening');
    clients[1].emit('close');await closed;
    expect(manager.servers.has(id)).toBe(false);
    expect(manager.list()[0].status).toBe('error');
    await manager.stop(id);
    expect(manager.list()[0]).toMatchObject({status:'stopped',enabled:false,error:''});
  }), 5000);
  it('protects damaged and newer rule files before editing', async () => fixture(async ({manager,localPort,remotePort}) => {
    const file=path.join(manager.dataDir,'forwardings.json');
    const raw=Buffer.from('{"hidden":"broken');
    fs.writeFileSync(file,raw);
    const broken=new ForwardingManager({dataDir:manager.dataDir,getConn:manager.getConn});
    expect(broken.list()).toEqual([]);
    const rule={serverId:'fixture',localPort,remotePort,enabled:false};
    await broken.upsert(rule);
    expect(fs.readFileSync(path.join(manager.dataDir,broken.stateFile.warning.backup))).toEqual(raw);
    const newer='{"version":4,"rules":[]}';
    fs.writeFileSync(file,newer);
    const locked=new ForwardingManager({dataDir:manager.dataDir,getConn:manager.getConn});
    await expect(locked.upsert(rule)).rejects.toThrow(/read-only/);
    expect(fs.readFileSync(file,'utf8')).toBe(newer);
  }));
  it('closes a listener and reports the error when a stop cannot be saved', async () => fixture(async ({manager,localPort,remotePort}) => {
    const id=await manager.upsert({serverId:'fixture',localPort,remotePort,enabled:true});
    const write=manager.stateFile.write;
    try {
      manager.stateFile.write=()=>{throw new Error('disk full');};
      await expect(manager.stop(id)).rejects.toThrow('disk full');
      expect(manager.servers.has(id)).toBe(false);
      expect(manager.list()[0]).toMatchObject({enabled:true,status:'error',error:'disk full'});
    } finally { manager.stateFile.write=write;await manager.stop(id); }
  }));
  it.each(['stop','disable','remove'])('cancels pending connection setup when requested to %s',async(action)=>fixture(async({manager,remotePort,localPort})=>{
    let release, entered;
    const gate=new Promise(resolve=>{release=resolve;}), ready=new Promise(resolve=>{entered=resolve;});
    const getConn=manager.getConn;
    manager.getConn=async(id)=>{entered();await gate;return getConn(id);};
    const rule={id:'pending',serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true};
    const starting=manager.upsert(rule);await ready;
    try {
      if(action==='stop')await manager.stop(rule.id);
      else if(action==='disable')await manager.upsert({...rule,enabled:false});
      else await manager.remove(rule.id);
    } finally {release();}
    await starting;
    expect(manager.servers.size).toBe(0);expect(manager.listenerQueues.size).toBe(0);
    if(action==='remove')expect(manager.list()).toEqual([]);
    else {expect(manager.list()[0].status).toBe('stopped');if(action==='disable')expect(manager.list()[0].enabled).toBe(false);}
  }),10000);
  it('cancels a pending SSH handshake even if it later rejects',async()=>fixture(async({manager,remotePort,localPort})=>{
    let rejectConnect, entered;const ready=new Promise(resolve=>{entered=resolve;});
    manager.getConn=async()=>({connect:()=>{entered();return new Promise((_,reject)=>{rejectConnect=reject;});},client:null});
    const starting=manager.upsert({id:'handshake',serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true});
    await ready;await manager.stop('handshake');rejectConnect(new Error('cancelled fixture handshake'));await starting;
    expect(manager.servers.size).toBe(0);expect(manager.list()[0].status).toBe('stopped');
  }),10000);
  it('closes a local socket when its SSH channel closes without an error',async()=>fixture(async({manager,remotePort,localPort,sockets})=>{
    const channel=new PassThrough();
    manager.getConn=async()=>({connect:async()=>{},client:{forwardOut:(_a,_b,_c,_d,cb)=>cb(null,channel)}});
    await manager.upsert({serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true});
    const client=await openAndEcho(localPort,sockets);const closed=new Promise(resolve=>client.once('close',resolve));
    channel.destroy();await closed;expect(client.destroyed).toBe(true);
  }),10000);
  it('destroys a late SSH channel after the local client has been stopped',async()=>fixture(async({manager,remotePort,localPort,sockets})=>{
    let callback, entered;const ready=new Promise(resolve=>{entered=resolve;});
    manager.getConn=async()=>({connect:async()=>{},client:{forwardOut:(_a,_b,_c,_d,cb)=>{callback=cb;entered();}}});
    const id=await manager.upsert({serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true});
    const client=net.connect(localPort,'127.0.0.1');sockets.add(client);client.on('error',()=>{});
    await ready;const closed=new Promise(resolve=>client.once('close',resolve));await manager.stop(id);await closed;
    const channel=new PassThrough();callback(null,channel);expect(channel.destroyed).toBe(true);
  }),10000);
  it('stops active forwarding connections instead of waiting indefinitely for clients',async()=>fixture(async({manager,remotePort,localPort,sockets})=>{
    const id=await manager.upsert({serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true});
    const client=await openAndEcho(localPort,sockets);
    const closed=new Promise(resolve=>client.once('close',resolve));
    let timer;const stopped=await Promise.race([manager.stop(id).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),1000);})]);clearTimeout(timer);
    expect(stopped,'stop must close active tunnels promptly').toBe(true);await closed;
    expect(manager.list()[0].status).toBe('stopped');
  }),10000);
  it('replaces an active rule without hanging and accepts a new client',async()=>fixture(async({manager,remotePort,localPort,sockets})=>{
    const rule={serverId:'fixture',localPort,remoteHost:'127.0.0.1',remotePort,enabled:true};
    const id=await manager.upsert(rule); const client=await openAndEcho(localPort,sockets);
    const closed=new Promise(resolve=>client.once('close',resolve));
    let timer;const changed=await Promise.race([manager.upsert({...rule,id}).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),1000);})]);clearTimeout(timer);
    expect(changed,'updating an active rule must complete').toBe(true);await closed;
    await openAndEcho(localPort,sockets);expect(manager.list()[0].status).toBe('listening');
  }),10000);
});
