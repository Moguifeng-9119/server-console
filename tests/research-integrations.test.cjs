import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createFakeSshd } from '../scripts/fake-sshd.cjs';
import { Connection } from '../electron/ssh.cjs';
import { mlflow } from '../electron/mlflow.cjs';
import { loopbackJSON } from '../electron/ssh-http.cjs';
import { ResearchDatabase } from '../electron/research-db.cjs';
import { collectManifest } from '../electron/reproducibility.cjs';

const clean = [];
afterEach(async () => { for (const fn of clean.splice(0).reverse()) await fn(); });

async function tunnel(handle) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  clean.push(() => { server.closeAllConnections(); server.close(); });
  const credentials = { username: 'test', password: 'fixture' };
  const daemon = await createFakeSshd({ port: 0, tcpPorts: [port], credentials, allowShell: false });
  clean.push(() => new Promise((r) => daemon.close(r)));
  const connection = new Connection({ id: 'fixture', host: '127.0.0.1', port: daemon.address().port, authType: 'password', ...credentials });
  clean.push(() => connection.close());
  return { connection, port };
}
describe('experiment integrations', () => {
  it('uses an authenticated SSH channel for read-only MLflow queries, paging and curve data', async () => {
    const calls = [];
    const { connection, port } = await tunnel(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const url = new URL(req.url, 'http://localhost/');
      calls.push([req.method, url.pathname, body ? JSON.parse(body) : null, req.headers['content-type']]);
      if (url.pathname.endsWith('/experiments/search')) return res.end(JSON.stringify({ experiments: [{ experiment_id: '3', name: 'Trial' }], next_page_token: 'page' }));
      if (url.pathname.endsWith('/runs/search')) return res.end(JSON.stringify({ runs: [{ info: { experiment_id: '3', run_id: 'run-1', status: 'FINISHED' }, data: { params: [{ key: 'token', value: 'secret' }, { key: 'lr', value: '0.1' }], metrics: [{ key: 'loss', value: 0 }, { key: 'acc', value: 'NaN' }] } }] }));
      res.end(JSON.stringify({ metrics: [{ key: url.searchParams.get('metric_key'), timestamp: 1660000000000, step: 0, value: 1 }] }));
    });
    const experiments = await mlflow(connection, { port, view: 'experiments', pageToken: 'previous' });
    expect(experiments).toEqual({ items: [{ id: '3', name: 'Trial' }], next: 'page' });
    const runs = await mlflow(connection, { port, view: 'runs', experimentId: '3' });
    expect(runs.items[0].parameters).toEqual({ lr: '0.1' });
    expect(runs.items[0].metrics).toEqual({ loss: 0, acc: null });
    expect((await mlflow(connection, { port, view: 'history', runId: 'run-1', metric: 'loss & x=y' })).items[0].value).toBe(1);
    expect(calls).toEqual([
      ['POST', '/api/2.0/mlflow/experiments/search', { max_results: 50, page_token: 'previous' }, 'application/json'],
      ['POST', '/api/2.0/mlflow/runs/search', { experiment_ids: ['3'], max_results: 25 }, 'application/json'],
      ['GET', '/api/2.0/mlflow/metrics/get-history', null, undefined],
    ]);
    await expect(mlflow(connection, { view: 'delete', port })).rejects.toThrow('Unknown');
    await expect(mlflow(connection, { view: 'history', port, runId: '../x', metric: 'a' })).rejects.toThrow('ID');
    expect(calls).toHaveLength(3);
  }, 15000);
  it('bounds responses and deadlines, and never follows redirects or forwards response bodies as errors', async () => {
    const { connection, port } = await tunnel((req, res) => {
      if (req.url === '/hang') return;
      if (req.url === '/redirect') res.writeHead(302, { Location: 'http://127.0.0.1/' });
      res.end('sensitive response');
    });
    await expect(loopbackJSON(connection, { port, path: '/redirect' })).rejects.toThrow('HTTP 302');
    await expect(loopbackJSON(connection, { port, path: '/oversize', limit: 2 })).rejects.toThrow('too large');
    await expect(loopbackJSON(connection, { port, path: '/invalid' })).rejects.toThrow('invalid JSON');
    await expect(loopbackJSON(connection, { port, path: '/hang', timeout: 100 })).rejects.toThrow('timed out');
  }, 15000);
  it('stores an explicit observation with independent failures and only allowlisted variables', async () => {
    const db = new DatabaseSync(':memory:'); clean.push(() => db.close());
    const store = new ResearchDatabase(db);
    const run = store.create({ id: 'run', serverId: 's', name: 'A', command: 'train --password="sensitive"', parameters: { api_key: 'sensitive' }, cwd: "/a'b" });
    const exec = async (command, timeout) => {
      expect(timeout).toBeLessThanOrEqual(20000);
      if (command.startsWith('cd')) {
        expect(command).toContain("'/a'\\''b'");
        return 'a'.repeat(40) + '\n__SC_STATUS__\n M config.json\n';
      }
      if (command.startsWith('python3')) return '__SC_ENV__' + JSON.stringify({ python: '3.12', kernel: 'Linux', pytorch: '2.7', pytorchCuda: '12', environment: { CUDA_VISIBLE_DEVICES: '0,1', PASSWORD: 'sensitive', OTHER: 'sensitive' } });
      throw new Error('nvidia-smi unavailable token=sensitive');
    };
    const manifest = await collectManifest({ run, exec, dataIdentifier: 'set-2' });
    expect(manifest.git).toMatchObject({ available: true, dirty: true, commit: 'a'.repeat(40) });
    expect(manifest.runtime).toMatchObject({ python: '3.12', pytorchCuda: '12', variables: { CUDA_VISIBLE_DEVICES: '0,1' } });
    expect(manifest.driver.available).toBe(false);
    expect(JSON.stringify(manifest)).not.toContain('sensitive');
    const record = store.manifestSave({ runId: run.id, manifest });
    expect(store.get(run.id).manifests).toEqual([record]);
    expect(store.manifestGet({ runId: run.id, id: record.id })).toEqual(manifest);
    store.cleanup(Date.now() + 40 * 86400000);
    expect(store.get(run.id).manifests).toHaveLength(1);
    store.remove(run.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM research_manifests').get().n).toBe(0);
    await expect(collectManifest({ run, exec, dataIdentifier: 'x'.repeat(513) })).rejects.toThrow('512');
  });
});
