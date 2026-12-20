import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useStore, setEditingProjectById, closeCommandPicker, showProjectNotice } from '../store';
import { flushSync } from 'react-dom';
import { ShelfModalSurface } from './ShelfModalSurface';
import type { QuickCommand } from '@shared/types';
import { isWorktreeUnavailable } from '@shared/worktree';
import { resolveQuickCommandTarget } from '../quick-command-target';
import { dismissOnBackdrop, dismissOnEscape, useDialogFocus } from '../utils/renderer-overlay';

export type CommandPickerKeyAction = 'up' | 'down' | 'execute' | 'close' | 'none';

/**
 * Decide what a keydown means for the command picker. Pure + exported so the
 * IME guard is unit-testable. While an IME composition is active (CJK candidate
 * selection in the filter input), arrows/Enter/Esc drive the candidate window —
 * defer EVERY key to the IME so the user can pick characters instead of
 * accidentally moving the selection / running a command. See GOTCHAS.
 *
 * Arrow keys navigate the command list.
 */
export function decideCommandPickerKey(
  key: string,
  isComposing: boolean,
): CommandPickerKeyAction {
  if (isComposing) return 'none';
  switch (key) {
    case 'ArrowDown': return 'down';
    case 'ArrowUp': return 'up';
    case 'Enter': return 'execute';
    case 'Escape': return 'close';
    default: return 'none';
  }
}

export function CommandPicker() {
  const { commandPickerVisible, projects, activeProjectIndex } = useStore();
  const [filter, setFilter] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useDialogFocus('.command-picker-input', commandPickerVisible);
  const inputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const project = projects[activeProjectIndex];
  const commands: readonly QuickCommand[] = project?.quickCommands ?? [];
  const filtered = commands.filter(
    (c) =>
      c.label.toLowerCase().includes(filter.toLowerCase()) ||
      c.command.toLowerCase().includes(filter.toLowerCase()),
  );

  useEffect(() => {
    if (commandPickerVisible) {
      setFilter('');
      setSelectedIndex(0);
    }
  }, [commandPickerVisible]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [filter]);

  // Scroll selected item into view
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const executeCommand = useCallback(
    (cmd: QuickCommand) => {
      if (!project) return;
      const target = resolveQuickCommandTarget(project, cmd.target);
      if (target.ok) {
        window.shelfApi.pty.input(target.tabId, cmd.command + '\n');
      } else {
        console.warn(
          `[quick-command] refused project=${project.id} label=${JSON.stringify(cmd.label)} `
          + `target=${JSON.stringify(cmd.target)} reason=${target.reason}`,
        );
        showProjectNotice({ projectId: project.id, severity: 'warning', message: target.message });
      }
      closeCommandPicker();
    },
    [project],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const action = decideCommandPickerKey(e.key, e.nativeEvent.isComposing);
    if (action === 'none') return;
    if (action === 'close') {
      dismissOnEscape(e, closeCommandPicker);
      return;
    }
    const editButton = editButtonRef.current;
    if (editButton && (action === 'up' || action === 'down')) {
      e.preventDefault();
      (e.target === editButton ? inputRef.current : editButton)?.focus();
      return;
    }
    if (action === 'execute' && editButton && e.target === editButton) return;
    e.preventDefault();
    switch (action) {
      case 'down':
        if (filtered.length > 0) setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
        break;
      case 'up':
        setSelectedIndex((i) => Math.max(i - 1, 0));
        break;
      case 'execute':
        if (filtered[selectedIndex]) executeCommand(filtered[selectedIndex]);
        break;
    }
  };

  if (!commandPickerVisible || !project) return null;

  return (
    <ShelfModalSurface label="Quick Commands" initialFocus=".command-picker-input" dismiss={closeCommandPicker}>
    <div className="command-picker-overlay" onMouseDown={e => dismissOnBackdrop(e, closeCommandPicker)}>
      <div className="command-picker" ref={dialogRef} tabIndex={-1} onKeyDown={handleKeyDown}>
        <input
          ref={inputRef}
          className="command-picker-input" data-field-independent
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Type to filter commands..."
        />
        <div className="command-picker-list" ref={listRef}>
          {filtered.length === 0 && (
            <div className="command-picker-empty">
              <div role="status">{commands.length === 0 ? 'No quick commands configured' : 'No matching commands'}</div>
              {commands.length === 0 && !isWorktreeUnavailable(project) && (
                <button
                  ref={editButtonRef}
                  className="secondary-action"
                  type="button"
                  onClick={() => {
                    flushSync(closeCommandPicker);
                    setEditingProjectById(project.id);
                  }}
                >
                  Edit Project
                </button>
              )}
            </div>
          )}
          {filtered.map((cmd, i) => (
            <button
              type="button"
              tabIndex={-1}
              aria-current={i === selectedIndex || undefined}
              onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
              key={`${cmd.label}-${cmd.command}-${i}`}
              className={`command-picker-item ${i === selectedIndex ? 'selected' : ''}`}
              onClick={() => executeCommand(cmd)}
              onMouseMove={event => {
                // Scrolling a new row under a stationary pointer must preserve keyboard selection.
                if (event.movementX || event.movementY) setSelectedIndex(i);
              }}
            >
              <span className="command-picker-label">{cmd.label}</span>
              <span className="command-picker-cmd">{cmd.command}</span>
              <span className="command-picker-target">
                {cmd.target === 'current' ? 'current tab' : cmd.target}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
    </ShelfModalSurface>
  );
}
