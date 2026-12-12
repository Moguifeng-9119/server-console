import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCode2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useStoreControls } from '../state';
import { formatBytes } from '../format';
import { Drawer } from './Drawer';
import './editor.css';

const CodeEditor = lazy(() => import('./CodeEditor'));
const LogViewer = lazy(() => import('./LogViewer'));
const EDIT_MAX = 512 * 1024;
type Mode = 'head' | 'tail' | 'log';
type Document = { text: string; contentHash?: string; truncated: boolean; size?: number };
type Props = { serverId: string; path: string; name: string; size?: number; onClose: () => void };
function editableEOL(value: string) {
  // Monaco normalizes a model's line endings. Avoid rewriting mixed endings by accident.
  return !/\r(?!\n)/.test(value) && !(value.includes('\r\n') && /(^|[^\r])\n/.test(value));
}

export function TextViewer({ serverId, path, name, size, onClose }: Props) {
  const { pushToast } = useStoreControls();
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>((size || 0) > EDIT_MAX ? 'log' : 'head');
  const [file, setFile] = useState<Document>();
  const [draft, setDraft] = useState('');
  const [revision, setRevision] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [conflict, setConflict] = useState(false), [remote, setRemote] = useState<Document>();
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState<'save' | 'compare' | 'read' | ''>('');
  const [error, setError] = useState('');
  const ticket = useRef(0);
  const dirty = !!file && draft !== file.text;
  const saving = busy === 'save';
  const guard = dirty || saving;
  const closing = () => { if (guard) setBlocked(true); else onClose(); };
  const editable = mode === 'head' && !!file?.contentHash && !file.truncated && editableEOL(file.text);
  const bytes = new TextEncoder().encode(draft).length;
  const tooLarge = bytes > EDIT_MAX;
  const request = useCallback(async (tail: boolean) => {
    if (!api) throw new Error(t('textViewer.readFail'));
    const result = await api.sftpReadText(serverId, path, tail);
    if (!result.ok || !result.data) throw new Error(result.error || t('textViewer.readFail'));
    return result.data;
  }, [serverId, path, t]);

  useLayoutEffect(() => {
    api?.editorBusy?.(guard);
    if (!guard) return;
    const warn = () => setBlocked(true);
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; warn(); };
    const remove = api?.onEditorBlocked?.(warn);
    window.addEventListener('beforeunload', prevent);
    window.addEventListener('sc:blocked-navigation', warn);
    return () => {
      api?.editorBusy?.(false); remove?.();
      window.removeEventListener('beforeunload', prevent);
      window.removeEventListener('sc:blocked-navigation', warn);
    };
  }, [guard]);

  const load = useCallback(async (next: Mode) => {
    const id = ++ticket.current;
    setMode(next); setBlocked(false); setError(''); setConflict(false); setRemote(undefined); setReviewing(false);
    setRevision(id);
    if (next === 'log') { setFile(undefined); setDraft(''); setBusy(''); return; }
    setBusy('read');
    try {
      const data = await request(next === 'tail');
      if (id !== ticket.current) return;
      setFile(data); setDraft(data.text);
    } catch (reason) {
      if (id === ticket.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (id === ticket.current) setBusy(''); }
  }, [request]);
  // Only an explicit reload can replace a draft after the initial mount.
  const initial = useRef({ mode, load });
  const cancelLoad = useCallback(() => { ticket.current++; }, []);
  useEffect(() => {
    const { load, mode } = initial.current;
    void load(mode);
    return cancelLoad;
  }, [cancelLoad]);
  function changeMode(next: Mode) {
    if (busy || (dirty && !window.confirm(t('textViewer.discardConfirm')))) return;
    setDraft(''); setFile(undefined);
    void load(next);
  }

  async function compare() {
    if (busy) return;
    const id = ++ticket.current;
    setBusy('compare'); setBlocked(false); setError('');
    try {
      const data = await request(false);
      if (id !== ticket.current) return;
      if (data.truncated || !data.contentHash || !editableEOL(data.text)) throw new Error(t('editor.readonly'));
      setRemote(data); setReviewing(true);
    } catch (reason) {
      if (id === ticket.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (id === ticket.current) setBusy(''); }
  }
  function useLatest() {
    if (!remote || busy) return;
    setFile(remote); setConflict(false); setRemote(undefined); setReviewing(false); setError('');
  }
  async function save() {
    if (!api || busy || !dirty || !editable || !file || !reviewing || conflict || tooLarge) return;
    const id = ++ticket.current;
    setBusy('save'); setBlocked(false); setError('');
    try {
      const result = await api.sftpWriteText(serverId, path, draft, file.contentHash);
      if (id !== ticket.current) return;
      if (result.code === 'TEXT_CHANGED') {
        setConflict(true); setReviewing(false); setError(t('editor.conflict')); return;
      }
      if (!result.ok || !result.data || typeof result.data !== 'object' || !result.data.contentHash) {
        throw new Error(result.error || t('textViewer.saveFail'));
      }
      setFile({ text: draft, contentHash: result.data.contentHash, truncated: false, size: bytes });
      setReviewing(false); setBlocked(false);
      pushToast({ level: 'info', title: t('textViewer.savedToast'), detail: path });
    } catch (reason) {
      if (id !== ticket.current) return;
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(detail); pushToast({ level: 'error', title: t('textViewer.saveFail'), detail });
    } finally { if (id === ticket.current) setBusy(''); }
  }

  const review = () => { if (dirty && !busy && !conflict && !tooLarge) setReviewing(true); };
  const actions = <div className="editor-view-tools">
    <div className="seg">{(['head', 'tail', 'log'] as Mode[]).map((item) =>
      <button key={item} className={mode === item ? 'on' : ''} aria-pressed={mode === item} disabled={!!busy} onClick={() => changeMode(item)}>
        {t(item === 'head' ? 'textViewer.head' : item === 'tail' ? 'textViewer.last500' : 'editor.log')}
      </button>)}</div>
    <span className="dim mono">{formatBytes(file?.size ?? size)}</span>
    {dirty && <span className="badge editor-warning">{t('textViewer.unsaved')}</span>}
  </div>;
  return createPortal(<Drawer id="editor" title={name} icon={FileCode2} onClose={closing} tools={actions}>
    <div className="viewer-dlg" data-unsaved={guard || undefined}>
      <div className="editor-path mono" title={path}>{path}</div>
      {reviewing && <div className="diff-labels">
        <span>− {t(remote ? 'editor.current' : 'editor.original')}</span><span>+ {t('editor.draft')}</span>
      </div>}
      <Suspense fallback={<div className="empty" role="status">{t('research.loading')}</div>}>
        {mode === 'log' ? <LogViewer key={revision} path={path} serverId={serverId} /> :
          busy === 'read' ? <div className="empty" role="status">{t('textViewer.reading')}</div> :
          file && <CodeEditor key={revision} name={name} value={draft} original={reviewing ? (remote || file).text : undefined}
            readOnly={!editable || !!busy || reviewing} diff={reviewing} onReview={review} onEdit={(v) => {
              setDraft(v); setBlocked(false); if (!conflict) setError('');
            }} />}
      </Suspense>
      {(blocked || error || tooLarge || (mode === 'head' && file && !editable)) && <div role="alert" className="editor-status">
        {blocked && <span>{t(saving ? 'textViewer.saving' : 'textViewer.unsavedNote')}</span>}
        {error && <span>{error}</span>}
        {tooLarge && <span>{t('editor.limit')}</span>}
        {mode === 'head' && file && !editable && <span>{t(file.truncated ? 'editor.partial' : 'editor.readonly')}</span>}
        {blocked && dirty && !busy && <button className="btn mini" onClick={() => { if (window.confirm(t('textViewer.discardConfirm'))) onClose(); }}>{t('editor.discard')}</button>}
        {error && !file && <button className="btn mini" onClick={() => void load(mode)}>{t('transfer.retryBtn')}</button>}
      </div>}
      {reviewing && <p className="editor-note">{t(remote ? 'editor.mergeNote' : 'features.conflictCheck')}</p>}
      {mode !== 'log' && <footer className="editor-footer">
        {file && <button className="btn" onClick={() => navigator.clipboard.writeText(draft).catch((reason) => setError(String(reason)))}>{t('textViewer.copyAll')}</button>}
        {reviewing && <button className="btn" disabled={!!busy} onClick={() => { setReviewing(false); setRemote(undefined); }}>{t('serverManager.edit')}</button>}
        {conflict && (remote
          ? <button className="btn primary" disabled={!!busy} onClick={useLatest}>{t('editor.keepDraft')}</button>
          : <button className="btn primary" disabled={!!busy} onClick={() => void compare()}><RefreshCw size={14} />{t(busy ? 'textViewer.reading' : 'editor.compare')}</button>)}
        {editable && !conflict && <button className="btn primary" disabled={!dirty || !!busy || tooLarge} onClick={() => reviewing ? void save() : review()}>
          {t(saving ? 'textViewer.saving' : !dirty ? 'textViewer.saved' : reviewing ? 'textViewer.saveToServer' : 'features.reviewChanges')}
        </button>}
      </footer>}
    </div>
  </Drawer>, document.body);
}
