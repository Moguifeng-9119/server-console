import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronsLeft, ChevronsRight, RefreshCw, Search } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { formatBytes } from '../format';
import type { LogChunk, LogSnapshot } from '../types';
import { PAGE, type LogResult, type LogRow } from '../log-reader';

type Page = Pick<LogChunk, 'offset' | 'end' | 'snapshot' | 'currentSize'> & { rows: LogRow[]; select: number; tail: boolean };
type SearchState = { query: string; hits: number[]; count: number; index: number; from: number; cursor: number; size: number };
const blank: SearchState = { query: '', hits: [], count: 0, index: -1, from: 0, cursor: 0, size: 0 };
const pageOf = (byte: number) => Math.floor(Math.max(0, byte) / PAGE) * PAGE;

function useReader(serverId: string, path: string) {
  const { t } = useTranslation();
  const worker = useRef<Worker | null>(null);
  const serial = useRef(0);
  const releases = useRef<(() => void) | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'scan' | 'page' | ''>('');
  const cancel = useCallback(() => {
    serial.current++;
    releases.current?.();
    releases.current = null;
    worker.current?.terminate(); worker.current = null;
  }, []);
  const start = useCallback((kind: 'scan' | 'page' | '') => {
    cancel(); setError(''); setBusy(kind);
    return serial.current;
  }, [cancel]);
  useEffect(() => cancel, [cancel]);
  const read = useCallback(async (id: number, offset: number, snapshot?: LogSnapshot, needle = '', select = -1) => {
    if (!api) throw new Error(t('textViewer.readFail'));
    const reply = await api.sftpReadChunk(serverId, path, offset, snapshot);
    if (id !== serial.current) return;
    if (!reply.ok || !reply.data) throw new Error(reply.code === 'TEXT_CHANGED' ? t('editor.rotated') : reply.error || t('textViewer.readFail'));
    const chunk = reply.data;
    const processor = worker.current ||= new Worker(new URL('../log-worker.ts', import.meta.url), { type: 'module' });
    const result = await new Promise<LogResult | undefined>((resolve, reject) => {
      const timer = window.setTimeout(() => { stop(); reject(new Error(t('editor.timeout'))); }, 8000);
      function stop() {
        clearTimeout(timer); releases.current = null;
        processor.onmessage = null; processor.onerror = null;
      }
      releases.current = () => { stop(); resolve(undefined); };
      processor.onmessage = ({ data }: MessageEvent<LogResult>) => {
        if (data.id !== id) return;
        stop();
        if (data.error) reject(new Error(t(data.error === 'TEXT_CHANGED' ? 'editor.rotated' : 'textViewer.binary'))); else resolve(data);
      };
      processor.onerror = () => { stop(); reject(new Error(t('textViewer.readFail'))); };
      try { processor.postMessage({ id, chunk, needle, select }, [chunk.raw.buffer]); }
      catch (reason) { stop(); reject(reason); }
    });
    if (!result || id !== serial.current) return;
    return { chunk, result };
  }, [serverId, path, t]);
  const fail = useCallback((id: number, reason: unknown) => {
    if (serial.current === id) setError(reason instanceof Error ? reason.message : String(reason));
  }, []);
  const done = useCallback((id: number) => { if (serial.current === id) setBusy(''); }, []);
  return { start, read, done, fail, busy, error, setError };
}

export default function LogViewer({ serverId, path, tail = false }: { serverId: string; path: string; tail?: boolean }) {
  const { t, i18n } = useTranslation();
  const { start, read, done, fail, busy, error, setError } = useReader(serverId, path);
  const [page, setPage] = useState<Page>();
  const [query, setQuery] = useState('');
  const [scan, setScan] = useState(blank);
  const container = useRef<HTMLDivElement>(null);
  const revealed = useRef<Page>();
  const rows = page?.rows || [];
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => container.current, estimateSize: () => 23, overscan: 12 });
  const open = useCallback(async (offset = 0, snapshot?: LogSnapshot, last = false, select = -1, needle = '') => {
    const id = start('page');
    if (!snapshot) { setScan(blank); setPage(undefined); }
    try {
      let data = await read(id, offset, snapshot, needle, select);
      if (!data) return;
      if (last && !snapshot && data.chunk.end < data.chunk.snapshot.size) {
        data = await read(id, pageOf(data.chunk.snapshot.size - 1), data.chunk.snapshot);
        if (!data) return;
      }
      const { offset: from, end, snapshot: pin, currentSize } = data.chunk;
      setPage({ rows: data.result.rows, snapshot: pin, currentSize, offset: from, end, select, tail: last });
    } catch (reason) { fail(id, reason); }
    finally { done(id); }
  }, [start, read, fail, done]);
  useEffect(() => { void open(0, undefined, tail); }, [open, tail]);
  useLayoutEffect(() => {
    if (!page || !container.current) return;
    const index = page.rows.findIndex((row) => row.marked != null);
    container.current.scrollTop = index >= 0 ? Math.max(0, index * 23 - 70) : page.tail ? page.rows.length * 23 : 0;
    container.current.scrollLeft = 0;
  }, [page]);
  useLayoutEffect(() => {
    const marker = container.current?.querySelector('mark');
    if (marker && page && page.select >= 0 && revealed.current !== page) {
      revealed.current = page;
      marker.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  });

  const search = async (resume = false) => {
    if (!page || !query || busy) return;
    if (new TextEncoder().encode(query).length > 512) { setError(t('editor.searchLimit')); return; }
    const id = start('scan');
    const from = resume ? scan.cursor : 0, size = page.snapshot.size;
    let state: SearchState = { ...blank, query, size, from, cursor: from };
    setScan(state);
    try {
      // Each user request scans at most 16 MiB. A subsequent request resumes.
      for (let pos = from; pos < Math.min(size, from + 64 * PAGE); pos += PAGE) {
        const data = await read(id, pos, page.snapshot, query);
        if (!data) return;
        const { chunk, result } = data;
        state = { ...state, hits: state.hits.concat(result.hits).slice(0, 250), count: state.count + result.count, cursor: chunk.end };
        setScan(state);
      }
      if (state.hits.length) {
        setScan({ ...state, index: 0 });
        await open(pageOf(state.hits[0]), page.snapshot, false, state.hits[0], query);
      }
    } catch (reason) { fail(id, reason); }
    finally { done(id); }
  };
  const jump = (delta: number) => {
    if (busy || !page || !scan.hits.length) return;
    const index = (scan.index + delta + scan.hits.length) % scan.hits.length, byte = scan.hits[index];
    setScan({ ...scan, index });
    void open(pageOf(byte), page.snapshot, false, byte, scan.query);
  };
  const navigate = (offset: number, last = false) => {
    setScan({ ...scan, index: -1 });
    void open(offset, page?.snapshot, last);
  };
  const size = page?.snapshot.size ?? 0;
  const bytes = (n: number) => n.toLocaleString(i18n.language);
  return <section className="log-viewer">
    <form className="log-controls" onSubmit={(e) => { e.preventDefault(); void search(); }}>
      <input type="search" value={query} disabled={!!busy} maxLength={512} onChange={(e) => { setQuery(e.target.value); setScan(blank); }}
        aria-label={t('editor.logFind')} placeholder={t('editor.logFind')} />
      {busy === 'scan' ? <button key="stop" className="btn mini" type="button" onClick={(event) => { event.preventDefault(); start(''); }}>{t('features.stop')}</button>
        : <button key="search" type="submit" className="btn mini" disabled={!page || !!busy || !query}><Search size={14} />{t('files.searchBtn')}</button>}
      {!!scan.query && scan.cursor < scan.size && !busy && <button className="btn mini" type="button" onClick={() => void search(true)}>{t('features.resume')}</button>}
      <button className="btn mini" type="button" title={t('files.reload')} disabled={!!busy} onClick={() => void open(0, undefined, tail)}><RefreshCw size={14} /></button>
    </form>
    {scan.query && <div className="log-hits">
      <span role="status">{formatBytes(scan.from)} – {formatBytes(scan.cursor)} / {formatBytes(scan.size)} · {t('editor.hits', { n: scan.count })}
        {scan.count > scan.hits.length && ' · ' + t('editor.firstHits')}</span>
      {!!scan.hits.length && <>
        <button className="btn mini" title={t('editor.prev')} disabled={!!busy} onClick={() => jump(-1)}><ArrowLeft size={14} /></button>
        <span>{scan.index + 1} / {scan.hits.length}</span>
        <button className="btn mini" title={t('editor.next')} disabled={!!busy} onClick={() => jump(1)}><ArrowRight size={14} /></button>
      </>}
    </div>}
    {error && <div role="alert" className="inline-status">{error}</div>}
    {busy === 'page' && <div role="status">{t('textViewer.reading')}</div>}
    <div className="log-lines mono" role="region" aria-label={t('editor.log')} tabIndex={0} ref={container}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map(({ index, start }) => {
          const row = rows[index], at = scan.index >= 0 ? row.marked : undefined;
          return <div className="log-line" key={row.byte} style={{ transform: 'translateY(' + start + 'px)' }}>
            <span className="log-address">{row.byte}</span>
            <span>{at == null ? row.text : <>{row.text.slice(0, at)}<mark>{row.text.slice(at, at + scan.query.length)}</mark>{row.text.slice(at + scan.query.length)}</>}</span>
          </div>;
        })}
      </div>
    </div>
    {page && <div className="log-controls">
      <button className="btn mini" disabled={!!busy || !page.offset} onClick={() => navigate(0)} title={t('textViewer.head')}><ChevronsLeft size={16} /></button>
      <button className="btn mini" disabled={!!busy || !page.offset} onClick={() => navigate(page.offset - PAGE)} title={t('editor.prevBlock')}><ArrowLeft size={16} /></button>
      <span className="mono">{bytes(page.offset)} – {bytes(page.end)} / {bytes(size)} B</span>
      <button className="btn mini" disabled={!!busy || page.end === size} onClick={() => navigate(page.end)} title={t('editor.nextBlock')}><ArrowRight size={16} /></button>
      <button className="btn mini" disabled={!!busy} onClick={() => navigate(pageOf(size - 1), true)} title={t('editor.lastBlock')}><ChevronsRight size={16} /></button>
      {page.currentSize > size && <span>{t('editor.appended')}</span>}
    </div>}
  </section>;
}
