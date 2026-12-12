import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { ParallelData, ParallelDone, ParallelSnapshot } from '../types';

// Fetch once on mount and after a revision gap. Large outputs then travel as
// suffixes only, including when short commands finish ahead of the run reply.
export function useParallelOutput() {
  const [snapshot, setSnapshot] = useState<ParallelSnapshot | null>(null);
  const [ready, setReady] = useState(!api);
  const [error, setError] = useState('');
  const current = useRef<ParallelSnapshot | null>(null);
  const generation = useRef(0);
  const update = useCallback((next: ParallelSnapshot | null) => {
    current.current = next;
    setSnapshot(next);
  }, []);

  const refresh = useCallback(async () => {
    if (!api) return;
    const request = ++generation.current;
    try {
      const next = await api.parallelCurrent();
      if (request !== generation.current) return;
      if (next && next.runId === current.current?.runId && next.revision < current.current.revision) return;
      update(next);
      setError('');
      setReady(true);
    } catch (e) {
      if (request === generation.current) { setError(String(e)); setReady(false); }
    }
  }, [update]);

  useEffect(() => {
    if (!api) return;
    const receive = (event: ParallelData | ParallelDone) => {
      const run = current.current;
      if (run?.runId === event.runId && event.revision <= run.revision) return;
      if (!run || run.runId !== event.runId || event.revision !== run.revision + 1) {
        void refresh();
        return;
      }
      if (!('serverId' in event)) {
        update({ ...run, ...event });
        return;
      }
      const { revision, retained, text, serverId, status, truncated, code, signal, error } = event;
      const rows = run.rows.map(row => row.serverId !== serverId ? row : {
        ...row, text: (row.text + text).slice(-retained), status, truncated, code, signal, error,
      });
      update({ ...run, revision, rows });
    };
    const offData = api.onParallelData(receive);
    const offDone = api.onParallelDone(receive);
    void refresh();
    return () => { generation.current += 1; offData(); offDone(); };
  }, [refresh, update]);
  return { snapshot, ready, error, refresh };
}
