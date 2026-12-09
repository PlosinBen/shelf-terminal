import { useEffect, useMemo, useState } from 'react';
import { GIT_CHANGE_SECTIONS, type GitReviewFile, type GitReviewRequest, type GitReviewResult } from '@shared/git-review';
import { closeRightSidebar } from '../store';
import { dismissOnEscape, useDialogFocus } from '../utils/renderer-overlay';
import { RightPanel } from './RightPanel';
import { ShelfModalSurface } from './ShelfModalSurface';
import { RefreshIcon } from './icons';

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

function FileList({ files, open }: { files: GitReviewFile[]; open: (index: number) => void }) {
  return <ul className="git-file-list">{files.map((file, index) => (
    <li key={file.path}>
      <button type="button" className="git-file-row" title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path} onClick={() => open(index)}>
        <span className="git-file-name">{file.path}</span>
        <span className="git-file-status">{file.status}</span>
      </button>
    </li>
  ))}</ul>;
}

function CommitFiles({ projectId, commit, open }: { projectId: string; commit: string; open: OpenFile }) {
  const request = useMemo(() => ({ kind: 'files', commit }) as const, [commit]);
  const result = useGitReview(projectId, request);
  return result?.kind === 'files' && result.files.length
    ? <FileList files={result.files} open={index => open({ entries: result.files.map(file => ({ file })), index, commit })} />
    : <ReviewNotice result={result} empty="No changed files." />;
}

function GitReviewList({ projectId, kind, open }: { projectId: string; kind: 'changes' | 'commits'; open: OpenFile }) {
  const request = useMemo(() => ({ kind }), [kind]);
  const result = useGitReview(projectId, request);
  const [expanded, setExpanded] = useState<string>();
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
    return <ul className="git-file-list">{result.commits.map(commit => <li key={commit.hash}>
      <button type="button" className="git-commit-row" aria-expanded={expanded === commit.hash}
        onClick={() => setExpanded(expanded === commit.hash ? undefined : commit.hash)}>
        <span className="git-commit-hash">{commit.shortHash}</span>
        <span>{commit.subject || '(No subject)'}</span>
        {commit.refs && <span className="git-commit-refs">{commit.refs}</span>}
      </button>
      {expanded === commit.hash && <CommitFiles projectId={projectId} commit={commit.hash} open={open} />}
    </li>)}</ul>;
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
      <span aria-hidden="true">{sign}</span><code>{line?.text}</code>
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
      <header className="git-review-header">
        <strong title={file.path}>{file.path}</strong>
        <button type="button" className="git-review-close secondary-action" aria-label="Close Git diff" onClick={dismiss}>×</button>
      </header>
      <div className="git-review-toolbar">
        <button type="button" className="secondary-action" aria-pressed={!split} onClick={() => setSplit(false)}>Unified</button>
        <button type="button" className="secondary-action" aria-pressed={split} onClick={() => setSplit(true)}>Split</button>
        <button type="button" className="secondary-action" aria-label="Previous file" disabled={index === 0} onClick={() => select({ ...selection, index: index - 1 })}>←</button>
        <button type="button" className="secondary-action" aria-label="Next file" disabled={index === entries.length - 1} onClick={() => select({ ...selection, index: index + 1 })}>→</button>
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
  return <RightPanel aria-label="Git" onRequestClose={() => closeRightSidebar('git')}
    header={<><span className="right-panel-title">Git</span>
      <button type="button" className="notes-new-btn" aria-label="Refresh Git" title="Refresh Git"
        disabled={!projectId} onClick={() => setRevision(revision + 1)}><RefreshIcon size={14} /></button></>}>
    <nav className="notes-filter-row" aria-label="Git views">
      <button type="button" className={`notes-filter-tab${kind === 'changes' ? ' active' : ''}`}
        aria-pressed={kind === 'changes'} onClick={() => setKind('changes')}>Changes</button>
      <button type="button" className={`notes-filter-tab${kind === 'commits' ? ' active' : ''}`}
        aria-pressed={kind === 'commits'} onClick={() => setKind('commits')}>Commits</button>
    </nav>
    <div className="git-panel-body">
      {projectId ? <GitReviewList key={`${kind}:${revision}`} projectId={projectId} kind={kind} open={setSelection} />
        : <div className="notes-empty">Select a project to view Git.</div>}
    </div>
    {projectId && selection && <GitDiffReview projectId={projectId} selection={selection} select={setSelection} dismiss={() => setSelection(undefined)} />}
  </RightPanel>;
}
