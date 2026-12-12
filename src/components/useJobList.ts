import { useCallback, useEffect, useRef, useState } from 'react';

// A mutation supersedes every older read. Switching servers remounts the board
// while the main process retains any submitted operation and its receipt.
export function useJobList<T>(fetchList: () => Promise<T>, interval: number) {
  const [data, setData] = useState<T>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const loading = useRef(false);
  const active = useRef(false);
  const invalidate = useCallback(() => {
    generation.current++;
    loading.current = false;
  }, []);

  const refresh = useCallback(async () => {
    if (pending.current || loading.current || !active.current) return;
    const seq = ++generation.current;
    loading.current = true;
    try {
      const next = await fetchList();
      if (seq === generation.current) { setData(next); setLoadError(''); }
    } catch (e) {
      if (seq === generation.current) setLoadError(String(e));
    } finally {
      if (seq === generation.current) loading.current = false;
    }
  }, [fetchList]);

  useEffect(() => {
    active.current = true;
    void refresh();
    const poll = window.setInterval(() => { if (!document.hidden) void refresh(); }, interval);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active.current = false;
      invalidate();
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refresh, interval, invalidate]);

  const act = async (operation: () => Promise<unknown>) => {
    if (pending.current || !active.current) return;
    pending.current = true;
    invalidate();
    setBusy(true);
    setActionError('');
    try { await operation(); }
    catch (error) { if (active.current) setActionError(String(error)); }
    finally {
      pending.current = false;
      if (active.current) { setBusy(false); void refresh(); }
    }
  };
  return { data, busy, refresh, act, loadError, actionError, clearError: () => setActionError('') };
}
