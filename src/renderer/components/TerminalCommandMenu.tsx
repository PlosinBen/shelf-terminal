import { useCallback, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { SOURCE_PANE_TAB_ATTRIBUTE } from '@shared/authorization';
import { appendComposerText } from '../project-window-state';
import { canEditAgentDraft } from '../agent-composer-availability';
import { getActiveProjectId, getProjectById, getProjectIndexById, setActiveTab, useStoreSelector } from '../store';
import { subscribeAgentAttention } from '../agentTabStore';
import { subscribeConnectionHealth } from '../store-connection-health';
import { subscribeDelegations } from '../delegationStore';
import { moveMenuFocus } from '../utils/renderer-overlay';
import {
  editableAgentTargets, terminalDraftBytes, terminalDraftPreview, TERMINAL_DRAFT_MAX_BYTES, terminalSelectionDraftPreview, type TerminalCommandText,
} from '../terminal-command-actions';
import type { TerminalCommandBlocks } from '../terminal-command-blocks';
import { ShelfModalSurface } from './ShelfModalSurface';

interface Props {
  id: number;
  origin: HTMLElement;
  blocks: TerminalCommandBlocks;
  tabId: string;
  projectId: string;
  projectCwd: string;
  dismiss: () => void;
}

function cycleDialogTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const current = items.findIndex(item => item === document.activeElement);
  items[(current + (event.shiftKey ? -1 : 1) + items.length) % items.length].focus();
}

function useEditableAgentTargets(projectId: string) {
  const project = useStoreSelector(store => store.projects.find(item => item.id === projectId));
  const subscribeTargets = useCallback((listener: () => void) => {
    const unsubscribe = [subscribeDelegations(listener), subscribeConnectionHealth(listener)];
    for (const tab of project?.tabs ?? []) {
      if (tab.type === 'agent') unsubscribe.push(subscribeAgentAttention(tab.id, listener));
    }
    return () => unsubscribe.forEach(off => off());
  }, [project]);
  const eligible = useSyncExternalStore(subscribeTargets, () =>
    editableAgentTargets(projectId, project, canEditAgentDraft).map(tab => tab.id).join('\0'));
  const eligibleIds = new Set(eligible.split('\0'));
  return project?.tabs.filter(tab => eligibleIds.has(tab.id)) ?? [];
}

export function TerminalCommandMenu({ id, origin, blocks, tabId, projectId, projectCwd, dismiss }: Props) {
  const targets = useEditableAgentTargets(projectId);
  const [block] = useState(() => blocks.commandText(id));
  const [preview, setPreview] = useState<TerminalCommandText>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const close = dismiss;
  if (!block) return null;
  if (preview) return <TerminalDraftDialog projectId={projectId} prepare={() => terminalDraftPreview(preview)} targets={targets} close={close} />;

  const recall = blocks.recall(id);
  const currentCwd = blocks.currentDirectory() ?? projectCwd;
  const rect = origin.getBoundingClientRect();
  const copy = async (field: 'command' | 'output') => {
    const text = blocks.commandText(id)?.[field];
    if (text === undefined) { setError('This text is no longer available.'); return; }
    try {
      await navigator.clipboard.writeText(text);
      close();
    } catch {
      setError('Could not write to the clipboard.');
    }
  };
  const bringBack = async () => {
    const command = blocks.recall(id);
    if (!command) { setError('The prompt is no longer empty.'); return; }
    setWorking(true);
    try {
      if (!await window.shelfApi.pty.recallCommand({ tabId, ...command })) {
        setError('The prompt is no longer available.');
        return;
      }
      blocks.recordInput(command.command);
      dismiss();
      requestAnimationFrame(() => blocks.focusPrompt());
    } catch {
      setError('Could not restore the command.');
    } finally {
      setWorking(false);
    }
  };

  return <TerminalActionsMenu label="Terminal command actions" x={rect.right} y={rect.top} close={close}>
    <header>
      <strong className={block.exitCode ? 'terminal-command-error' : undefined}>
        Exit {block.exitCode}{block.durationMs !== undefined && ` · ${(block.durationMs / 1000).toFixed(2)} s`}
      </strong>
      {block.cwd && <span>{block.cwd}</span>}
      {block.output === undefined && <span>Output incomplete</span>}
    </header>
    <button disabled={block.output === undefined} onClick={() => void copy('output')}>Copy output</button>
    <button disabled={block.command === undefined} onClick={() => void copy('command')}>Copy command</button>
    <button disabled={!recall || working} title={recall ? undefined : 'Requires a complete single-line command and an empty prompt.'}
      onClick={() => void bringBack()}>Restore to input</button>
    {recall && <p className="terminal-command-current-directory" title={currentCwd}>Current directory · {currentCwd}</p>}
    <button className="terminal-draft-action" disabled={!targets.length || (block.output === undefined && block.command === undefined)}
      onClick={() => {
        const updated = blocks.commandText(id);
        if (updated) setPreview(updated);
      }}>Add to Agent draft…</button>
    {error && <p role="status">{error}</p>}
  </TerminalActionsMenu>;
}

export function TerminalSelectionActions({ projectId, selection, cwd, anchor, dismiss }: {
  projectId: string;
  selection: string;
  cwd: string;
  anchor?: { x: number; y: number };
  dismiss: () => void;
}) {
  const targets = useEditableAgentTargets(projectId);
  const [showPreview, setShowPreview] = useState(false);
  const [error, setError] = useState('');
  if (!anchor || showPreview) return <TerminalDraftDialog projectId={projectId}
    prepare={() => terminalSelectionDraftPreview(selection, cwd)} targets={targets} close={dismiss} />;
  return <TerminalActionsMenu label="Terminal selection actions" x={anchor.x} y={anchor.y} compact close={dismiss}>
    <button onClick={async () => {
      try {
        await navigator.clipboard.writeText(selection);
        dismiss();
      } catch {
        setError('Could not write to the clipboard.');
      }
    }}>Copy</button>
    <button className="terminal-draft-action" disabled={!targets.length}
      onClick={() => setShowPreview(true)}>Add selection to Agent draft…</button>
    {error && <p role="status">{error}</p>}
  </TerminalActionsMenu>;
}

function TerminalActionsMenu({ label, x, y, close, compact, children }: {
  label: string;
  x: number;
  y: number;
  close: () => void;
  compact?: boolean;
  children: ReactNode;
}) {
  return <ShelfModalSurface label={label} className="terminal-command-surface"
    initialFocus=".terminal-command-menu button:not(:disabled)" dismiss={close}>
    <div className="terminal-command-menu-backdrop" onClick={close} onContextMenu={event => event.preventDefault()}>
      <section className={compact ? 'terminal-command-menu terminal-selection-menu' : 'terminal-command-menu'}
        onClick={event => event.stopPropagation()} onKeyDown={event => {
          cycleDialogTab(event);
          moveMenuFocus(event);
        }} style={{ '--command-menu-x': `${x}px`, '--command-menu-y': `${y}px` } as CSSProperties}>
        {children}
      </section>
    </div>
  </ShelfModalSurface>;
}

function TerminalDraftDialog({ projectId, prepare, targets, close }: {
  projectId: string;
  prepare: () => ReturnType<typeof terminalDraftPreview>;
  targets: readonly { id: string; label: string }[];
  close: () => void;
}) {
  const [initial] = useState(prepare);
  const [text, setText] = useState(initial.text);
  const [selection, setSelection] = useState(() => targets.length === 1 ? targets[0].id : '');
  const [error, setError] = useState('');
  const target = targets.some(tab => tab.id === selection) ? selection : '';
  const bytes = terminalDraftBytes(text);
  return <ShelfModalSurface label="Add to Agent draft" className="terminal-draft-surface modal-centered"
    initialFocus="select" dismiss={close}>
    <form className="terminal-draft-dialog" onKeyDown={cycleDialogTab} onSubmit={event => {
      event.preventDefault();
      if (!text.trim() || bytes > TERMINAL_DRAFT_MAX_BYTES || !targets.some(tab => tab.id === target)) return;
      const project = getProjectById(projectId);
      if (!project || getActiveProjectId() !== projectId
        || !editableAgentTargets(projectId, project, canEditAgentDraft).some(tab => tab.id === target)) {
        setError('This Agent draft is no longer editable.');
        return;
      }
      appendComposerText(target, text);
      close();
      setActiveTab(getProjectIndexById(projectId), project.tabs.findIndex(tab => tab.id === target));
      requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>(`[${SOURCE_PANE_TAB_ATTRIBUTE}="${CSS.escape(target)}"] .agent-textarea`)?.focus();
      });
    }}>
      <header><h2>Add to Agent draft</h2><p>Review the text and remove anything you don’t want to include.</p></header>
      <label>Agent tab
        <select value={target} onChange={event => setSelection(event.target.value)}>
          {(!target || targets.length > 1) && <option value="">Choose an Agent tab</option>}
          {targets.map(tab => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
        </select>
      </label>
      <label>Text to append
        <textarea value={text} onChange={event => setText(event.target.value)} spellCheck={false} />
      </label>
      <p className="terminal-draft-size" aria-live="polite">
        {initial.truncated && 'Terminal context was truncated. '}
        {bytes > TERMINAL_DRAFT_MAX_BYTES ? 'Reduce the text to 16 KiB or less.' : `${bytes.toLocaleString()} bytes / 16 KiB`}
      </p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="conn-btn conn-btn-cancel" onClick={close}>Cancel</button>
        <button className="primary-action" disabled={!target || !text.trim() || bytes > TERMINAL_DRAFT_MAX_BYTES}>Append to draft</button>
      </footer>
    </form>
  </ShelfModalSurface>;
}
