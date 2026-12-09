import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GIT_CHANGE_SECTIONS, GIT_COMMIT_DETAIL, type GitReviewCommit, type GitReviewFile, type GitReviewRequest, type GitReviewResult } from '@shared/git-review';
import { closeRightSidebar } from '../store';
import { dismissOnEscape, useDialogFocus } from '../utils/renderer-overlay';
import { RightPanel } from './RightPanel';
import { ShelfModalSurface } from './ShelfModalSurface';
import { CloseIcon, RefreshIcon } from './icons';

type ReviewSelection = { entries: { file: GitReviewFile; untracked?: boolean }[]; index: number; commit?: string };
type OpenFile = (selection: ReviewSelection) => void;

function useGitReview(projectId: string, request: GitReviewRequest) {
  const [response, setResponse] = useState<{ request: GitReviewRequest; result: GitReviewResult }>();
  useEffect(() => {
    let current = true;
    const receive = (result: GitReviewResult) => {
      if (current) setResponse({ request, result });
    };
    void window.shelfApi.gitReview(projectId, request).then(receive, (error: Error) => {
      receive({ kind: 'notice', message: error.message });
    });
    return () => { current = false; };
  }, [projectId, request]);
  return response?.request === request ? response.result : undefined;
}

function ReviewNotice({ result, empty, className = 'notes-empty' }: { result?: GitReviewResult; empty: string; className?: string }) {
  return <div className={className} role="status">{result?.kind === 'notice' ? result.message : result ? empty : 'Loading…'}</div>;
}

function FileList({ files, open, commit = false }: { files: GitReviewFile[]; open: (index: number) => void; commit?: boolean }) {
  return <ul className="git-file-list">{files.map((file, index) => {
    const slash = commit ? file.path.lastIndexOf('/') : -1;
    return <li key={file.path}>
      <button type="button" className="git-file-row" title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path} onClick={() => open(index)}>
        <span className="git-file-name">{file.path.slice(slash + 1)}
          {slash !== -1 && <span className="git-file-directory">{file.path.slice(0, slash)}</span>}
        </span>
        <span className="git-file-status">{file.status}</span>
      </button>
    </li>;
  })}</ul>;
}

function CommitDetail({ projectId, commit, open }: { projectId: string; commit: GitReviewCommit; open: OpenFile }) {
  const request = useMemo(() => ({ kind: GIT_COMMIT_DETAIL, commit: commit.hash }) as const, [commit.hash]);
  const result = useGitReview(projectId, request);
  if (result?.kind !== GIT_COMMIT_DETAIL) return <ReviewNotice result={result} empty="Commit details are unavailable." />;
  const message = result.message.replace(/\n$/, '');
  const bodyStart = message.indexOf('\n\n');
  const subject = bodyStart === -1 ? message : message.slice(0, bodyStart);
  const body = bodyStart === -1 ? '' : message.slice(bodyStart + 2);
  const entries = result.files.map(file => ({ file }));
  return <>
    <div className="git-commit-message">
      <h2>{subject || '(No subject)'}</h2>
      <CommitMetadata commit={commit} />
      {body && <p>{body}</p>}
    </div>
    <h3>{entries.length} changed {entries.length === 1 ? 'file' : 'files'}</h3>
    <FileList files={result.files} commit open={index => open({ entries, index, commit: commit.hash })} />
  </>;
}

function CommitMetadata({ commit }: { commit: GitReviewCommit }) {
  return <span className="git-commit-meta">
    <span className="git-commit-hash">{commit.shortHash}</span>
    {commit.refs && <span>{commit.refs}</span>}
  </span>;
}

function CommitRow({ commit, select }: { commit: GitReviewCommit; select: (commit: GitReviewCommit, row: HTMLButtonElement) => void }) {
  const subject = commit.subject || '(No subject)';
  const label = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect>();
  const active = hovered || focused;
  useLayoutEffect(() => {
    const node = label.current;
    if (!active || !node) return;
    const scroller = node.closest('.git-panel-body');
    const update = () => {
      const bounds = node.getBoundingClientRect();
      const viewport = scroller?.getBoundingClientRect();
      const visible = viewport && bounds.bottom > viewport.top && bounds.top < viewport.bottom;
      setAnchor(visible && node.scrollWidth > node.clientWidth ? bounds : undefined);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [active, subject]);
  const above = anchor && anchor.bottom > window.innerHeight / 2;
  return <li>
    <button type="button" className="git-commit-row" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={event => setFocused(event.currentTarget.matches(':focus-visible'))} onBlur={() => setFocused(false)}
      onClick={event => {
        setHovered(false);
        setFocused(false);
        select(commit, event.currentTarget);
      }}>
      <span ref={label} className="git-commit-subject">{subject}</span>
      <CommitMetadata commit={commit} />
    </button>
    {active && anchor && createPortal(
      <span className="git-commit-tooltip" role="tooltip" style={{
        left: anchor.left, width: anchor.width,
        ...(above ? { bottom: window.innerHeight - anchor.top } : { top: anchor.bottom }),
      }}>{subject}</span>, document.body)}
  </li>;
}

function GitReviewList({ projectId, kind, open, selectCommit }: {
  projectId: string;
  kind: 'changes' | 'commits';
  open: OpenFile;
  selectCommit: (commit: GitReviewCommit, row: HTMLButtonElement) => void;
}) {
  const request = useMemo(() => ({ kind }), [kind]);
  const result = useGitReview(projectId, request);
  if (result?.kind === 'changes') {
    const sections = GIT_CHANGE_SECTIONS.filter(section => result.sections[section].length);
    const entries = sections.flatMap(section => result.sections[section].map(file => ({ file, untracked: section === 'Untracked' })));
    if (!entries.length) return <ReviewNotice result={result} empty="Working tree is clean." />;
    let offset = 0;
    return sections.map(section => {
      const files = result.sections[section];
      const start = offset;
      offset += files.length;
      return <section key={section}>
        <h3>{section}</h3>
        <FileList files={files} open={index => open({ entries, index: start + index })} />
      </section>;
    });
  }
  if (result?.kind === 'commits' && result.commits.length) {
    return <ul className="git-file-list">{result.commits.map(commit => (
      <CommitRow key={commit.hash} commit={commit} select={selectCommit} />
    ))}</ul>;
  }
  return <ReviewNotice result={result} empty="No commits on this checkout." />;
}

interface PatchLine {
  text: string;
  type: 'add' | 'delete' | 'context' | 'meta';
  oldLine?: number;
  newLine?: number;
}

function readPatch(patch: string): PatchLine[] {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  return patch.replace(/\n$/, '').split('\n').map(text => {
    if (text.startsWith('diff --git ')) inHunk = false;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
    } else if (inHunk) {
      switch (text[0]) {
        case '+': return { text: text.slice(1), type: 'add', newLine: newLine++ };
        case '-': return { text: text.slice(1), type: 'delete', oldLine: oldLine++ };
        case ' ': return { text: text.slice(1), type: 'context', oldLine: oldLine++, newLine: newLine++ };
      }
    }
    return { text, type: 'meta' };
  });
}

function splitRows(lines: PatchLine[]) {
  const rows: [PatchLine | undefined, PatchLine | undefined][] = [];
  let removed: PatchLine[] = [];
  let added: PatchLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push([removed[i], added[i]]);
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.type === 'delete') removed.push(line);
    else if (line.type === 'add') added.push(line);
    else if (line.type !== 'meta' || !line.text.startsWith('\\')) {
      flush();
      rows.push([line, line.type === 'context' ? line : undefined]);
    }
  }
  flush();
  return rows;
}

function PatchBody({ patch, split, copy }: { patch: string; split: boolean; copy: (line: number) => void }) {
  const lines = useMemo(() => readPatch(patch), [patch]);
  function cell(line: PatchLine | undefined, number: number | undefined, key: string) {
    const sign = line?.type === 'add' ? '+' : line?.type === 'delete' ? '−' : ' ';
    return <div key={key} className={`git-diff-cell git-diff-${line?.type ?? 'blank'}`}>
      {number === undefined ? <span className="git-line-number" /> :
        <button type="button" className="git-line-number" aria-label={`Copy path:${number}`} title={`Copy path:${number}`} onClick={() => copy(number)}>{number}</button>}
      <span className="git-diff-sign" aria-hidden="true">{sign}</span><code>{line?.text}</code>
    </div>;
  }
  if (!split) return <div className="git-patch">{lines.map((line, i) => cell(line, line.newLine ?? line.oldLine, String(i)))}</div>;
  return <div className="git-patch">{splitRows(lines).map(([left, right], i) => left?.type === 'meta'
    ? cell(left, undefined, String(i))
    : <div className="git-diff-pair" key={i}>{cell(left, left?.oldLine, 'old')}{cell(right, right?.newLine, 'new')}</div>)}</div>;
}

function GitDiffReview({ projectId, selection, select, dismiss }: {
  projectId: string;
  selection: ReviewSelection;
  select: (selection: ReviewSelection) => void;
  dismiss: () => void;
}) {
  const { entries, index, commit } = selection;
  const { file, untracked } = entries[index];
  const request = useMemo(() => ({ kind: 'diff', file, commit, untracked }) as const, [file, commit, untracked]);
  const result = useGitReview(projectId, request);
  const focus = useDialogFocus('.git-review-close');
  const [split, setSplit] = useState(false);
  const [copyStatus, setCopyStatus] = useState<{ request: GitReviewRequest; text: string }>();
  function copy(line: number) {
    void navigator.clipboard.writeText(`${file.path}:${line}`).then(
      () => setCopyStatus({ request, text: 'Copied' }),
      () => setCopyStatus({ request, text: 'Could not copy' }),
    );
  }
  return <ShelfModalSurface innerDialog className="git-review-surface" initialFocus=".git-review-close" dismiss={dismiss}>
    <div ref={focus} className="git-review-dialog" role="dialog" aria-modal="true" aria-label="Git diff"
      onKeyDown={event => dismissOnEscape(event, dismiss)}>
      <header className="settings-header git-review-header">
        <span title={file.path}>{file.path}</span>
        <button type="button" className="settings-close git-review-close" aria-label="Close Git diff" onClick={dismiss}><CloseIcon size={16} /></button>
      </header>
      <div className="notes-filter-row git-review-toolbar">
        <button type="button" className={`notes-filter-tab${split ? '' : ' active'}`} aria-pressed={!split} onClick={() => setSplit(false)}>Unified</button>
        <button type="button" className={`notes-filter-tab${split ? ' active' : ''}`} aria-pressed={split} onClick={() => setSplit(true)}>Split</button>
        <div className="git-review-navigation">
          <button type="button" className="notes-new-btn" aria-label="Previous file" disabled={index === 0} onClick={() => select({ ...selection, index: index - 1 })}>←</button>
          <button type="button" className="notes-new-btn" aria-label="Next file" disabled={index === entries.length - 1} onClick={() => select({ ...selection, index: index + 1 })}>→</button>
        </div>
        <span role="status">{copyStatus?.request === request ? copyStatus.text : ''}</span>
      </div>
      <div className="git-review-body" key={index}>
        {result?.kind === 'diff' ? <PatchBody patch={result.patch} split={split} copy={copy} />
          : <ReviewNotice result={result} empty="No file differences." className="git-review-notice" />}
      </div>
    </div>
  </ShelfModalSurface>;
}

export function GitRightPanel({ projectId }: { projectId?: string }) {
  const [kind, setKind] = useState<'changes' | 'commits'>('changes');
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<ReviewSelection>();
  const [commit, setCommit] = useState<GitReviewCommit>();
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const origin = useRef<{ row: HTMLButtonElement; scrollTop: number }>(null);
  useLayoutEffect(() => {
    if (commit) {
      back.current?.focus();
    } else if (origin.current && list.current) {
      list.current.scrollTop = origin.current.scrollTop;
      origin.current.row.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [commit]);
  return <RightPanel aria-label="Git" onRequestClose={() => closeRightSidebar('git')}
    header={commit ? <button ref={back} type="button" className="notes-back" onClick={() => setCommit(undefined)}>‹ Back</button>
      : <><span className="right-panel-title">Git</span>
      <button type="button" className="notes-new-btn" aria-label="Refresh Git" title="Refresh Git"
        disabled={!projectId} onClick={() => setRevision(revision + 1)}><RefreshIcon size={14} /></button></>}>
    {!commit && <nav className="notes-filter-row" aria-label="Git views">
      <button type="button" className={`notes-filter-tab${kind === 'changes' ? ' active' : ''}`}
        aria-pressed={kind === 'changes'} onClick={() => setKind('changes')}>Changes</button>
      <button type="button" className={`notes-filter-tab${kind === 'commits' ? ' active' : ''}`}
        aria-pressed={kind === 'commits'} onClick={() => setKind('commits')}>Commits</button>
    </nav>}
    <div className="git-panel-body" ref={list} hidden={Boolean(commit)}>
      {projectId ? <GitReviewList key={`${kind}:${revision}`} projectId={projectId} kind={kind} open={setSelection}
        selectCommit={(selected, row) => {
          origin.current = { row, scrollTop: list.current?.scrollTop ?? 0 };
          setCommit(selected);
        }} />
        : <div className="notes-empty">Select a project to view Git.</div>}
    </div>
    {projectId && commit && <div className="git-panel-body">
      <CommitDetail key={commit.hash} projectId={projectId} commit={commit} open={setSelection} />
    </div>}
    {projectId && selection && <GitDiffReview projectId={projectId} selection={selection} select={setSelection} dismiss={() => setSelection(undefined)} />}
  </RightPanel>;
}
