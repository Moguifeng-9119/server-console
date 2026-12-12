import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Replace, Search, X } from 'lucide-react';
import 'monaco-editor/features/codicon/register.js';
import { editor, KeyCode, KeyMod } from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/browser/widget/diffEditor/diffEditor.contribution.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker.js?worker';

globalThis.MonacoEnvironment = { getWorker(_id, label) { return label === 'json' ? new JsonWorker() : new EditorWorker(); } };
jsonDefaults.setDiagnosticsOptions({ validate: true, enableSchemaRequest: false, schemas: [] });
jsonDefaults.setModeConfiguration({ tokens: true, diagnostics: true });

function theme(dark: boolean) {
  const ink = dark ? '#f7f7f7' : '#171717', muted = dark ? '#b8b8b8' : '#595959';
  const paper = dark ? '#202020' : '#ffffff', line = dark ? '#2b2b2b' : '#f5f5f5';
  const wash = dark ? '#ffffff' : '#000000';
  editor.defineTheme(dark ? 'graphite-dark' : 'graphite-light', {
    base: dark ? 'vs-dark' : 'vs', inherit: false,
    rules: [
      { token: '', foreground: ink.slice(1), background: paper.slice(1) },
      { token: 'comment', foreground: muted.slice(1), fontStyle: 'italic' },
      { token: 'keyword', foreground: ink.slice(1), fontStyle: 'bold' },
      { token: 'type', foreground: ink.slice(1), fontStyle: 'bold' },
      { token: 'string', foreground: muted.slice(1) },
      { token: 'string.key.json', foreground: ink.slice(1), fontStyle: 'bold' },
      { token: 'number', foreground: ink.slice(1), fontStyle: 'italic' },
      { token: 'delimiter', foreground: muted.slice(1) },
    ],
    colors: {
      'editor.background': paper, 'editor.foreground': ink, 'editorLineNumber.foreground': muted, 'editorLineNumber.activeForeground': ink,
      'editorCursor.foreground': ink, 'editor.lineHighlightBackground': line, 'editor.selectionBackground': wash + '30',
      'editor.inactiveSelectionBackground': wash + '20', 'editor.selectionHighlightBackground': wash + '16',
      'editorIndentGuide.background1': wash + '17', 'editorIndentGuide.activeBackground1': wash + '43',
      'editorOverviewRuler.border': paper, 'focusBorder': muted, 'editorGutter.background': paper, 'editorWhitespace.foreground': muted,
      'diffEditor.insertedTextBackground': wash + '24', 'diffEditor.removedTextBackground': wash + '10',
      'diffEditor.insertedLineBackground': wash + '12', 'diffEditor.removedLineBackground': wash + '0a',
      'diffEditorGutter.insertedLineBackground': wash + '17', 'diffEditorGutter.removedLineBackground': wash + '0d',
      'diffEditorOverview.insertedForeground': muted, 'diffEditorOverview.removedForeground': muted,
    },
  });
}
theme(false); theme(true);
function languageOf(name: string) {
  const extension = name.toLowerCase().split('.').pop() || '';
  const types: Record<string, string> = { py: 'python', pyi: 'python', json: 'json', yaml: 'yaml', yml: 'yaml', sh: 'shell', bash: 'shell' };
  return Object.prototype.hasOwnProperty.call(types, extension) ? types[extension] : 'plaintext';
}
type Props = {
  name: string; value: string; original?: string; onEdit: (value: string) => void; onReview: () => void;
  readOnly: boolean; diff: boolean;
};
type Editor = editor.IStandaloneCodeEditor | editor.IStandaloneDiffEditor;
type Model = editor.ITextModel;
const isDark = () => document.documentElement.dataset.theme === 'dark';
const followTheme = () => editor.setTheme(isDark() ? 'graphite-dark' : 'graphite-light');
const MAX_REPLACE = 5000;

export default function CodeEditor({ name, value, original, onEdit, onReview, readOnly, diff }: Props) {
  const { t } = useTranslation();
  const holder = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null);
  const current = useRef<editor.IStandaloneCodeEditor | null>(null);
  const model = useRef<Model | null>(null);
  const latest = useRef({ value, onEdit, onReview, readOnly });
  latest.current = { value, onEdit, onReview, readOnly };
  const [find, setFind] = useState(false), [query, setQuery] = useState(''), [replace, setReplace] = useState('');
  const [feedback, setFeedback] = useState('');
  const lang = languageOf(name);

  useLayoutEffect(() => {
    const modified = editor.createModel(latest.current.value, lang);
    model.current = modified;
    const watcher = modified.onDidChangeContent(() => {
      const next = modified.getValue(undefined, true);
      if (latest.current.value !== next) latest.current.onEdit(next);
      setFeedback('');
    });
    const observer = new MutationObserver(followTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { observer.disconnect(); watcher.dispose(); model.current = null; queueMicrotask(() => modified.dispose()); };
  }, [lang]);
  useLayoutEffect(() => {
    const modified = model.current;
    if (!holder.current || !modified) return;
    const options: editor.IStandaloneEditorConstructionOptions = {
      theme: isDark() ? 'graphite-dark' : 'graphite-light',
      automaticLayout: true, ariaLabel: name, readOnly: latest.current.readOnly, fontSize: 13, lineHeight: 21, lineNumbersMinChars: 3,
      fontFamily: 'Cascadia Mono, Consolas, Menlo, monospace', scrollBeyondLastLine: false, minimap: { enabled: false },
      padding: { top: 12, bottom: 12 }, overviewRulerLanes: 0, colorDecorators: false, links: false, contextmenu: false,
      unicodeHighlight: { ambiguousCharacters: false, nonBasicASCII: false }, folding: false, renderLineHighlight: 'all',
      bracketPairColorization: { enabled: false }, wordWrap: 'off', matchBrackets: 'never', stickyScroll: { enabled: false },
      find: { seedSearchStringFromSelection: 'never' }, quickSuggestions: false, tabSize: lang === 'python' ? 4 : 2,
    };
    let view: Editor;
    let originalModel: Model | undefined;
    let comparison: editor.IDiffEditorViewModel | undefined;
    if (diff && original != null) {
      originalModel = editor.createModel(original, lang);
      const compare = editor.createDiffEditor(holder.current, {
        ...options, originalEditable: false, renderSideBySide: true, renderSideBySideInlineBreakpoint: 620,
        renderOverviewRuler: false, ignoreTrimWhitespace: false, renderMarginRevertIcon: false, maxComputationTime: 1800,
        diffAlgorithm: 'advanced', enableSplitViewResizing: true,
      });
      // Own the comparison so a pending worker request is cancelled before
      // either text model disappears, including on a rapid return to editing.
      comparison = compare.createViewModel({ original: originalModel, modified });
      compare.setModel(comparison);
      view = compare; current.current = compare.getModifiedEditor();
    } else {
      view = editor.create(holder.current, { ...options, model: modified });
      current.current = view;
    }
    const code = current.current;
    setFeedback('');
    const show = () => { setFind(true); requestAnimationFrame(() => field.current?.select()); };
    code.addCommand(KeyMod.CtrlCmd | KeyCode.KeyF, show);
    code.addCommand(KeyMod.CtrlCmd | KeyCode.KeyH, show);
    code.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, () => latest.current.onReview());
    return () => {
      current.current = null;
      view.dispose();
      comparison?.dispose();
      originalModel?.dispose();
    };
  }, [diff, lang, name, original]);
  useEffect(() => { current.current?.updateOptions({ readOnly }); }, [readOnly, diff, original]);
  useEffect(() => {
    if (find) field.current?.focus();
  }, [find]);

  const search = (action: 'forward' | 'back' | 'replace' | 'all') => {
    const code = current.current, source = model.current;
    if (!query || !code || !source) return;
    const selection = code.getSelection();
    const results = source.findMatches(query, false, false, true, null, false, MAX_REPLACE + 1);
    const count = results.length;
    if (!count) { setFeedback(t('editor.none')); return; }
    const pastLimit = count > MAX_REPLACE;
    if (action === 'all' && !readOnly) {
      if (pastLimit || new TextEncoder().encode(replace).length * count > 512 * 1024) {
        setFeedback(t('editor.tooMany')); return;
      }
      code.pushUndoStop(); code.executeEdits('replace', results.map(({ range }) => ({ range, text: replace }))); code.pushUndoStop();
      setFeedback(t('editor.replaced', { n: count })); return;
    }
    if (action === 'replace' && !readOnly && selection && source.getValueInRange(selection) === query) {
      code.pushUndoStop(); code.executeEdits('replace', [{ range: selection, text: replace }]); code.pushUndoStop();
      setFeedback(t('editor.replaced', { n: 1 })); return;
    }
    const pos = selection?.getPosition() || { lineNumber: 1, column: 1 };
    const match = action === 'back'
      ? source.findPreviousMatch(query, selection?.getStartPosition() || pos, false, true, null, false)
      : source.findNextMatch(query, pos, false, true, null, false);
    if (!match) return;
    code.setSelection(match.range); code.revealRangeInCenterIfOutsideViewport(match.range);
    const index = results.findIndex((m) => m.range.equalsRange(match.range));
    setFeedback(pastLimit ? MAX_REPLACE + '+' : (index + 1) + ' / ' + count);
  };

  const dismiss = () => { setFind(false); current.current?.focus(); };
  return <div className="code-editor" data-language={lang} data-readonly={readOnly} data-diff={diff}>
    <div className="code-toolbar">
      {!find && <button className="btn mini" onClick={() => setFind(true)}><Search size={14} />{t('editor.findReplace')}</button>}
      {find && <form className="find-bar" data-escape-local onSubmit={(e) => { e.preventDefault(); search('forward'); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); dismiss(); } }}>
        <input ref={field} maxLength={512} placeholder={t('editor.find')} aria-label={t('editor.find')} value={query}
          onChange={(e) => { setQuery(e.target.value); setFeedback(''); }} />
        <button disabled={!query} className="btn mini" title={t('editor.prev')} type="button" onClick={() => search('back')}><ArrowUp size={15} /></button>
        <button disabled={!query} className="btn mini" title={t('editor.next')}><ArrowDown size={15} /></button>
        {!readOnly && <>
          <input value={replace} maxLength={4096} onChange={(e) => setReplace(e.target.value)} aria-label={t('editor.replace')} placeholder={t('editor.replace')} />
          <button disabled={!query} className="btn mini" type="button" onClick={() => search('replace')}><Replace size={14} />{t('editor.replace')}</button>
          <button disabled={!query} className="btn mini" type="button" onClick={() => search('all')}>{t('editor.replaceAll')}</button>
        </>}
        <span role="status">{feedback}</span>
        <button className="btn mini" type="button" onClick={dismiss} title={t('settings.close')}><X size={14} /></button>
      </form>}
      {!find && <span className="mono dim">{lang === 'plaintext' ? 'UTF-8' : lang.toUpperCase() + '  ·  UTF-8'}</span>}
    </div>
    <div ref={holder} className="code-stage" />
  </div>;
}
