import { RightPanelDetail } from './RightPanelDetail';
import { PanelButton, PanelEmptyState, PanelFilterBar, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GIT_CHANGE_SECTIONS, GIT_COMMIT_DETAIL, type GitReviewCommit, type GitReviewFile, type GitReviewRequest, type GitReviewResult } from '@shared/git-review';
import { closeRightSidebar } from '../store';
import { dismissOnEscape, useDialogFocus } from '../utils/renderer-overlay';
import { RightPanel, RightPanelIconButton } from './RightPanel';
import { ShelfModalSurface } from './ShelfModalSurface';
import { ArrowLeftIcon, CloseIcon, RefreshIcon } from './icons';

type ReviewSelection = { file: GitReviewFile; untracked?: boolean; commit?: string };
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

function ReviewNotice({ result, empty, className }: { result?: GitReviewResult; empty: string; className?: string }) {
  return <PanelEmptyState className={className} role="status">{result?.kind === 'notice' ? result.message : result ? empty : 'Loading…'}</PanelEmptyState>;
}

function FileList({ files, open, commit = false }: { files: GitReviewFile[]; open: (file: GitReviewFile) => void; commit?: boolean }) {
  return <PanelList>{files.map(file => {
    const slash = commit ? file.path.lastIndexOf('/') : -1;
    return <li key={file.path}>
      <PanelListRow
        className="git-file-row"
        title={<span className="git-file-name">{file.path.slice(slash + 1)}</span>}
        subtitle={slash !== -1 ? <span className="git-file-directory">{file.path.slice(0, slash)}</span> : undefined}
        meta={<StatusBadge className="git-file-status">{file.status}</StatusBadge>}
        button={{
          title: file.previousPath ? `${file.previousPath} → ${file.path}` : file.path,
          onClick: event => {
            event.currentTarget.focus({ preventScroll: true });
            open(file);
          },
        }}
      />
    </li>;
  })}</PanelList>;
}

function CommitDetail({ projectId, commit, open }: { projectId: string; commit: GitReviewCommit; open: OpenFile }) {
  const request = useMemo(() => ({ kind: GIT_COMMIT_DETAIL, commit: commit.hash }) as const, [commit.hash]);
  const result = useGitReview(projectId, request);
  if (result?.kind !== GIT_COMMIT_DETAIL) return <ReviewNotice result={result} empty="Commit details are unavailable." />;
  const message = result.message.replace(/\n$/, '');
  const bodyStart = message.indexOf('\n\n');
  const subject = bodyStart === -1 ? message : message.slice(0, bodyStart);
  const body = bodyStart === -1 ? '' : message.slice(bodyStart + 2);
  const files = result.files;
  return <RightPanelDetail title={subject || '(No subject)'} identity={commit.shortHash}
    subtitle={<CommitMetadata commit={commit} />}
    metadata={<><div>{commit.hash}</div>{commit.refs && <div>{commit.refs}</div>}<div>{files.length} changed files</div></>}>
    {body && <p className="git-detail-message">{body}</p>}
    <h3>{files.length} changed {files.length === 1 ? 'file' : 'files'}</h3>
    <FileList files={files} commit open={file => open({ file, commit: commit.hash })} />
  </RightPanelDetail>;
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
  const [anchor, setAnchor] = useState<{ subjectBounds: DOMRect; rowBounds: DOMRect }>();
  const active = hovered || focused;
  useLayoutEffect(() => {
    const node = label.current;
    if (!active || !node) return;
    const row = node.closest('.git-commit-row');
    const scroller = row?.closest('.git-panel-body');
    if (!row || !scroller) return;
    const update = () => {
      const subjectBounds = node.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      const visible = subjectBounds.bottom > viewport.top && subjectBounds.top < viewport.bottom;
      setAnchor(visible && node.scrollWidth > node.clientWidth
        ? { subjectBounds, rowBounds: row.getBoundingClientRect() }
        : undefined);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    observer.observe(row);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [active, subject]);
  const above = anchor && anchor.rowBounds.bottom > window.innerHeight / 2;
  return <li>
    <PanelListRow
      className="git-commit-row"
      title={<span ref={label} className="git-commit-subject">{subject}</span>}
      subtitle={<CommitMetadata commit={commit} />}
      button={{
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: event => setFocused(event.currentTarget.matches(':focus-visible')),
        onBlur: () => setFocused(false),
        onClick: event => {
          setHovered(false);
          setFocused(false);
          select(commit, event.currentTarget);
        },
      }}
    />
    {active && anchor && createPortal(
      <span className="git-commit-tooltip" role="tooltip" style={{
        left: anchor.subjectBounds.left, width: anchor.subjectBounds.width,
        ...(above ? { bottom: window.innerHeight - anchor.rowBounds.top } : { top: anchor.rowBounds.bottom }),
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
    if (!sections.length) return <ReviewNotice result={result} empty="Working tree is clean." />;
    return sections.map(section => <section key={section}>
      <h3>{section}</h3>
      <FileList files={result.sections[section]} open={file => open({ file, untracked: section === 'Untracked' })} />
    </section>);
  }
  if (result?.kind === 'commits' && result.commits.length) {
    return <PanelList>{result.commits.map(commit => (
      <CommitRow key={commit.hash} commit={commit} select={selectCommit} />
    ))}</PanelList>;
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

function GitDiffReview({ projectId, selection: { file, commit, untracked }, dismiss }: {
  projectId: string;
  selection: ReviewSelection;
  dismiss: () => void;
}) {
  const request = useMemo(() => ({ kind: 'diff', file, commit, untracked }) as const, [file, commit, untracked]);
  const result = useGitReview(projectId, request);
  const focus = useDialogFocus('.git-review-close');
  const [split, setSplit] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  function copy(line: number) {
    void navigator.clipboard.writeText(`${file.path}:${line}`).then(
      () => setCopyStatus('Copied'),
      () => setCopyStatus('Could not copy'),
    );
  }
  return <ShelfModalSurface innerDialog className="git-review-surface modal-centered" initialFocus=".git-review-close" dismiss={dismiss}>
    <div ref={focus} className="git-review-dialog" role="dialog" aria-modal="true" aria-label="Git diff"
      onKeyDown={event => {
        // Let the native dialog handle Tab before the workspace's field-only handler.
        if (event.key === 'Tab') event.stopPropagation();
        dismissOnEscape(event, dismiss);
      }}>
      <header className="settings-header git-review-header">
        <span title={file.path}>{file.path}</span>
        <button type="button" className="settings-close git-review-close" aria-label="Close Git diff" onClick={dismiss}><CloseIcon size={16} /></button>
      </header>
      <PanelFilterBar className="git-review-toolbar">
        <PanelButton variant="selection" aria-pressed={!split} onClick={() => setSplit(false)}>Unified</PanelButton>
        <PanelButton variant="selection" aria-pressed={split} onClick={() => setSplit(true)}>Split</PanelButton>
        <span role="status">{copyStatus}</span>
      </PanelFilterBar>
      <div className="git-review-body">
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
    header={<>
      {commit && <RightPanelIconButton back ref={back} label="Back to commits" icon={ArrowLeftIcon} onClick={() => setCommit(undefined)} />}
      <span className="right-panel-title">Git</span>
      {!commit && <RightPanelIconButton label="Refresh Git" icon={RefreshIcon} disabled={!projectId}
        onClick={() => setRevision(revision + 1)} />}
    </>}>
    {!commit && <PanelFilterBar as="nav" aria-label="Git views">
      <PanelButton variant="selection"
        aria-pressed={kind === 'changes'} onClick={() => setKind('changes')}>Changes</PanelButton>
      <PanelButton variant="selection"
        aria-pressed={kind === 'commits'} onClick={() => setKind('commits')}>Commits</PanelButton>
    </PanelFilterBar>}
    <div className="git-panel-body" ref={list} hidden={Boolean(commit)}>
      {projectId ? <GitReviewList key={`${kind}:${revision}`} projectId={projectId} kind={kind} open={setSelection}
        selectCommit={(selected, row) => {
          origin.current = { row, scrollTop: list.current?.scrollTop ?? 0 };
          setCommit(selected);
        }} />
        : <PanelEmptyState>Select a project to view Git.</PanelEmptyState>}
    </div>
    {projectId && commit && <CommitDetail key={commit.hash} projectId={projectId} commit={commit} open={setSelection} />}
    {projectId && selection && <GitDiffReview projectId={projectId} selection={selection} dismiss={() => setSelection(undefined)} />}
  </RightPanel>;
}
