import { describe, expect, it } from 'vitest';
import { alignRuns } from '../src/research/comparison';
import type { Run } from '../src/research/schema';
const run = { id: 'a', createdAt: 1000, startedAt: 1000 } as Run;
describe('experiment alignment', () => {
  it('aligns distinct steps without converting absent samples into observed gaps', () => {
    expect(alignRuns([{ run, series: { total: 2, downsampled: false, points: [{ at: 1000, step: 1, value: 3 }, { at: 2000, step: 3, value: null }] } }, { run, series: { total: 1, downsampled: false, points: [{ at: 2000, step: 2, value: 5 }] } }], 'step')).toEqual([[1, 2, 3], [3, undefined, null], [undefined, 5, undefined]]);
  });
  it('aligns relative seconds, retains downsampling gaps and uses the last repeated step', () => {
    const series = { total: 2, downsampled: true, points: [{ at: 1000, step: 1, value: 3 }, { at: 2000, step: 1, value: 5, missing: 1 }] };
    expect(alignRuns([{ run, series }], 'elapsed')).toEqual([[0, 1], [3, null]]);
    expect(alignRuns([{ run, series }], 'step')).toEqual([[1], [null]]);
    expect(alignRuns(Array.from({ length: 10 }, () => ({ run, series })), 'step')).toHaveLength(9);
  });
});
