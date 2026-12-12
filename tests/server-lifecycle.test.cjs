import { it, describe, expect } from 'vitest';
import { prepareServer, sameConnection, sameEndpoint, inUse } from '../electron/server-lifecycle.cjs';
import { Pool } from '../electron/ssh.cjs';
const base = { id: 'a', host: 'host', username: 'user', authType: 'password', password: 'private', port: 22 };
describe('Server editing and SSH sessions', () => {
  it('preserves the live connection for display-only edits and reuses auth for the same endpoint', () => {
    const pool = new Pool();
    const original = prepareServer(null, base);
    const edited = prepareServer(original, { name: 'New', group: 'Lab', password: '', id: 'forged' });
    expect(edited).toMatchObject({ name: 'New', password: base.password, id: 'a' });
    expect(sameConnection(original, edited)).toBe(true);
    expect(pool.get(original)).toBe(pool.get(edited)); pool.remove('a');
  });
  it.each([{ host: 'elsewhere' }, { username: 'someone' }, { port: 23 }, { proxyJump: 'jumphost' }])('does not reuse saved credentials on a changed destination %o', (change) => {
    const edited = prepareServer(base, change);
    expect(edited.password).toBe('');
    expect(sameConnection(base, edited)).toBe(false); expect(sameEndpoint(base, edited)).toBe(false);
    expect(prepareServer(base, { ...change, password: 'new' }).password).toBe('new');
  });
  it('drops credentials on mode and key path changes and replaces authenticated pool entries', () => {
    const pool = new Pool(), old = pool.get(base);
    const key = prepareServer(base, { authType: 'key', keyPath: '/key', passphrase: 'private' });
    expect(key.password).toBe(''); expect(prepareServer(key, { keyPath: '/other' }).passphrase).toBe('');
    expect(prepareServer(key, { name: 'New' }).passphrase).toBe('private');
    expect(pool.get(key)).not.toBe(old);
    const agent = prepareServer(key, { authType: 'agent' });
    expect(agent.passphrase).toBe(''); expect(agent.keyPath).toBe(''); pool.remove('a');
  });
  it('protects both endpoints of paused and active work', () => {
    const tasks = new Map([['1', { serverId: 'a', peerId: 'b', status: 'paused' }]]);
    for (const id of ['a', 'b']) expect(inUse(id, { transfers: { tasks } })).toBe(true);
    expect(inUse('c', { transfers: { tasks } })).toBe(false);
    const workbench = { running: new Set(), data: { tasks: [{ serverId: 'a', schedule: { enabled: true } }], logs: [] } };
    expect(inUse('a', { workbench })).toBe(true);
    expect(inUse('a', { devsync: { pairs: [{ serverId: 'a', enabled: true }] } })).toBe(true);
    expect(inUse('a', { forwardings: { list: () => [{ serverId: 'a', enabled: false }] } })).toBe(false);
    expect(inUse('a', { forwardings: { list: () => [{ serverId: 'a', status: 'starting', enabled: false }] } })).toBe(true);
  });
});
