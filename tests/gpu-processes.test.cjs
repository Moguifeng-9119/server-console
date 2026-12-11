import { it, expect } from 'vitest';
import { inspectionCommand, parseInspection, inspect } from '../electron/monitoring/gpu-processes.cjs';

const data = [
  '__CARDS__', '0, GPU-0', '1, GPU-1', '__PMON__', '# gpu pid type sm mem enc dec command', '# Idx # C/G % % % % name',
  '0 25 C 0 5 0 0 python', '1 25 C - - - - python', '0 55 G 32 1 - - graphics', '__PMON_OK__',
  '__APPS__', 'GPU-0, 25, 1024', 'GPU-1, 25, [N/A]', '__APPS_OK__',
  '__PS__', '12 1 me sh', '22 12 me sh', '25 22 me python', '55 1 other graphics',
  '__TASKS__', 'exp 12 880 880', '__DONE__',
].join('\n');
const tasks = [{ remoteId: 'exp', name: 'Run' }];

it('links multi-GPU descendants to the verified runner and distinguishes zero SM, missing utilization and absent VRAM', () => {
  const result = parseInspection(data, tasks, 100);
  expect(result).toMatchObject({ at: 100, pmon: true, apps: true });
  expect(result.rows).toHaveLength(3);
  expect(result.rows[0]).toMatchObject({ pid: 25, runId: 'exp', run: 'Run', sm: 0, bandwidth: 5, memMb: 1024, user: 'me' });
  expect(result.rows[1]).toMatchObject({ pid: 55, runId: null, memMb: null, sm: 32 });
  expect(result.rows[2]).toMatchObject({ pid: 25, index: 1, runId: 'exp', sm: null, memMb: null });
});
it('ignores PID reuse, unknown runs, invalid runner IDs and incomplete responses', () => {
  expect(parseInspection(data.replace('880 880', '880 881'), tasks, 1).rows.every((row) => !row.runId)).toBe(true);
  expect(parseInspection(data, [], 1).rows.every((row) => !row.runId)).toBe(true);
  expect(inspectionCommand(['invalid;cmd', 'valid_name'])).not.toContain('invalid;cmd');
  expect(() => parseInspection(data.replace('__DONE__', ''), tasks, 1)).toThrow('Incomplete');
});
it('retains compute occupancy on unsupported pmon hosts and flags failed compute queries', () => {
  const noPmon = data.replace('__PMON_OK__', '');
  const compute = parseInspection(noPmon, tasks, 1);
  expect(compute).toMatchObject({ apps: true, pmon: false });
  expect(compute.rows[0]).toMatchObject({ sm: null, bandwidth: null, memMb: 1024 });
  expect(parseInspection(noPmon.replace('__APPS_OK__', ''), [], 1)).toMatchObject({ apps: false, pmon: false, rows: [] });
  expect(parseInspection(data.replace('GPU-1, 25', 'MIG-1, 25'), [], 1).apps).toBe(false);
});
it('coalesces overlapping requests and restricts runner lookup to current server and live tasks', async () => {
  let count = 0; const connection = {};
  const manager = { data: { tasks: [
    { ...tasks[0], serverId: 'a', status: 'running' }, { serverId: 'b', status: 'running', remoteId: 'other' },
    { serverId: 'a', status: 'failed', remoteId: 'ended' },
  ] }, server: () => connection, exec: async (_id, command) => {
    count++; expect(command).toContain('in exp; do'); expect(command).not.toMatch(/other|ended/); return data;
  } };
  await Promise.all([inspect(manager, 'a'), inspect(manager, 'a')]);
  expect(count).toBe(1);
});
