import { dismissOnEscape, hasRendererOverlay, useDialogFocus } from '../utils/renderer-overlay';
import React, { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Generic selection panel anchored above the agent input bar. Used for
 * permission prompts (allow once / allow for session / deny) and for any
 * provider-emitted picker request (model picker, future effort/perm-mode
 * pickers).
 *
 * One panel rendered at a time per AgentView — render the higher-priority
 * one when both permission and picker want to display (see AgentView for
 * the priority gate). Internal state owns the keyboard cursor.
 *
 * CSS classes are shared with the legacy permission popup so the visual
 * language stays consistent (`agent-permission`, `agent-perm-option`, etc.).
 */
export interface SelectionOption {
  value: string;
  label: string;
  description?: string;
  /**
   * Color hint. `allow` (green-ish) is also the neutral default for
   * non-binary pickers. `deny` (red-ish) marks destructive choices like the
   * Deny button on permission prompts. Renderer maps via CSS class.
   */
  kind?: 'allow' | 'deny';
}

export interface SelectionPanelProps {
  modal?: boolean;
  scopeToPanel?: boolean;
  /** Allow Escape from the owning pane for a local config picker. */
  settingsPane?: RefObject<HTMLElement | null>;
  /** Route status-bar picker keys from the composer while it retains DOM focus. */
  settingsComposer?: RefObject<HTMLTextAreaElement | null>;
  composing?: RefObject<boolean>;
  title: React.ReactNode;
  /** Optional description block shown between title and options (e.g. tool input JSON for permission). */
  description?: React.ReactNode;
  options: SelectionOption[];
  /** If true, Escape cancels (calls onCancel). Default false — permission prompts must be resolved. */
  cancellable?: boolean;
  /** Require a fresh Enter press to confirm each request in a queued prompt. */
  ignoreRepeatedEnter?: boolean;
  /** Initial cursor position (default 0). */
  initialSelected?: number;
  /** Hint footer (e.g. "↑↓ select · Enter confirm · Esc cancel"). Auto-generated if not provided. */
  hint?: React.ReactNode;
  onSelect: (value: string) => void;
  onCancel?: () => void;
}

export type SelectionKeyDecision =
  | { kind: 'move'; index: number }
  | { kind: 'select'; index: number }
  | { kind: 'cancel' }
  | { kind: 'ignore' };

export function decideSelectionKey(
  key: string,
  selected: number,
  optionCount: number,
  cancellable: boolean,
  isComposing: boolean,
): SelectionKeyDecision {
  if (isComposing || optionCount === 0) return { kind: 'ignore' };
  if (key === 'ArrowUp') {
    return { kind: 'move', index: selected > 0 ? selected - 1 : optionCount - 1 };
  }
  if (key === 'ArrowDown') {
    return { kind: 'move', index: selected < optionCount - 1 ? selected + 1 : 0 };
  }
  if (key === 'Enter') return { kind: 'select', index: selected };
  if (key === 'Escape' && cancellable) return { kind: 'cancel' };
  return { kind: 'ignore' };
}

export function SelectionPanel({
  title,
  description,
  options,
  cancellable = false,
  ignoreRepeatedEnter = false,
  modal = false,
  scopeToPanel = false,
  settingsPane,
  settingsComposer,
  composing,
  initialSelected = 0,
  hint,
  onSelect,
  onCancel,
}: SelectionPanelProps) {
  const panelRef = useDialogFocus(':scope', modal);
  const selectedOption = useRef<HTMLButtonElement>(null);
  const pointerInSettingsPane = useRef(false);
  const titleId = useId();
  const [selected, setSelected] = useState(
    initialSelected >= 0 && initialSelected < options.length ? initialSelected : 0,
  );

  useLayoutEffect(() => {
    if (settingsPane && !settingsComposer) selectedOption.current?.focus();
  }, [settingsPane, settingsComposer]);

  useEffect(() => {
    if (!settingsPane) return;
    const rememberPane = (event: PointerEvent) => {
      const pane = settingsPane.current;
      pointerInSettingsPane.current = !!pane && event.composedPath().includes(pane);
    };
    window.addEventListener('pointerdown', rememberPane, true);
    return () => window.removeEventListener('pointerdown', rememberPane, true);
  }, [settingsPane]);

  useEffect(() => {
    if (options.length === 0) return;
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || composing?.current) return;
      const path = e.composedPath();
      const escape = e.key === 'Escape';
      if (modal && (escape || !path.some(target => target === panelRef.current))) return;
      const pane = settingsPane?.current;
      // A pointer press on blank pane space leaves Chromium's focus on body.
      const escapeInPane = escape && pane && (path.includes(pane)
        || (e.target === document.body && pointerInSettingsPane.current));
      const keyboardTarget = settingsComposer ? settingsComposer.current : panelRef.current;
      if (scopeToPanel && !escapeInPane && !path.some(target => target === keyboardTarget)) return;
      if ((escape && e.repeat) || ((settingsPane || (escape && scopeToPanel)) && hasRendererOverlay())) return;
      const decision = decideSelectionKey(e.key, selected, options.length, cancellable, false);
      if (decision.kind === 'ignore') return;
      e.preventDefault();
      if (decision.kind === 'select' && ignoreRepeatedEnter && e.repeat) return;
      if (decision.kind === 'move') {
        setSelected(decision.index);
        if ((e.target as Element | null)?.closest?.('button.agent-perm-option')) {
          panelRef.current?.querySelectorAll<HTMLButtonElement>('button.agent-perm-option')[decision.index]?.focus();
        }
      }
      else if (decision.kind === 'cancel') onCancel?.();
      else {
        const option = options[decision.index];
        if (option) onSelect(option.value);
      }
    };
    // Capture phase so we beat xterm / global combo handlers that consume keys.
    const ownerWindow = panelRef.current?.ownerDocument.defaultView ?? window;
    ownerWindow.addEventListener('keydown', handler, true);
    return () => ownerWindow.removeEventListener('keydown', handler, true);
  }, [options, selected, cancellable, ignoreRepeatedEnter, onSelect, onCancel, scopeToPanel, settingsPane, settingsComposer, composing, modal, panelRef]);

  const defaultHint = (
    <>
      <kbd>↑</kbd><kbd>↓</kbd> select · <kbd>Enter</kbd> confirm
      {cancellable && <> · <kbd>Esc</kbd> cancel</>}
    </>
  );

  return (
    <div
      className="agent-permission"
      ref={panelRef}
      tabIndex={modal || (scopeToPanel && !settingsPane) ? -1 : undefined}
      onKeyDown={modal && cancellable ? event => dismissOnEscape(event, () => onCancel?.()) : undefined}
      role={modal ? 'dialog' : scopeToPanel ? 'group' : undefined}
      aria-modal={modal || undefined}
      aria-labelledby={modal || scopeToPanel ? titleId : undefined}
    >
      <div className="agent-permission-header" id={titleId}>{title}</div>
      {description && <div className="agent-permission-input">{description}</div>}
      <div className="agent-perm-options">
        {options.map((opt, i) => {
          const kindCls = `agent-perm-option-${opt.kind ?? 'allow'}`;
          const selCls = selected === i ? ' selected' : '';
          return (
            <button
              key={opt.value}
              type="button"
              tabIndex={-1}
              ref={settingsPane && !settingsComposer && selected === i ? selectedOption : undefined}
              aria-current={(modal || settingsComposer) && selected === i ? true : undefined}
              className={`agent-perm-option ${kindCls}${selCls}`}
              onFocus={() => setSelected(i)}
              onMouseDown={modal || settingsComposer ? event => {
                if (event.button === 0) event.preventDefault();
              } : undefined}
              onClick={() => onSelect(opt.value)}
            >
              <span className="agent-perm-indicator" aria-hidden="true">{selected === i ? '▶' : ' '}</span>
              <span className="agent-perm-option-label">
                {opt.label}
                {opt.description && <span className="agent-perm-option-description">{opt.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {(modal || settingsComposer) && <div className="sr-only" role="status">{options[selected]?.label}</div>}
      <div className="agent-perm-hint">{hint ?? defaultHint}</div>
    </div>
  );
}
