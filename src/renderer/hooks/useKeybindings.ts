import { isModifierKey, keyCombo } from '@shared/key-combo';
import { DOUBLE_SHIFT, SEARCH_EVERYWHERE_ACTION } from '@shared/search-everywhere';
import { createDoubleShift } from '@shared/double-shift';
import { setSearchEverywhereVisible } from '../store-ui';
import { useEffect, useRef } from 'react';
import {
  toggleProjectList,
  toggleSearch,
  toggleCommandPicker,
  toggleSettings,
  openQuickNote,
  toggleRightSidebar,
  setActiveProject,
  setActiveTab,
  toggleHideDisconnected,
  useStore,
  getUiSliceSnapshot,
} from '../store';
import { emit, Events } from '../events';
import { FOCUS_WORKSPACE_CONTROLS_ACTION, TOGGLE_CONNECTED_FILTER_ACTION, type KeybindingAction } from '@shared/types';
import { hasRendererOverlay } from '../utils/renderer-overlay';
import { OPEN_SHELF_MODAL_SURFACE } from '@shared/shelf-modal';
import { ATTENTION_SURFACE, TOGGLE_ATTENTION_EVENT, attentionShortcutAction } from '../attention-navigation';
import { WORKSPACE_CONTROL_SELECTOR } from '../utils/workspace-controls';
import { formatCombo } from '../utils/format-keybinding';
import { TERMINAL_JUMP_ACTION, TERMINAL_SELECTION_DRAFT_ACTION } from '@shared/terminal-shell-integration';
import { terminalJumpForFocus, terminalSelectionDraftForFocus } from '../components/TerminalView';
import { terminalSelectionShortcutAllowed } from '../terminal-command-actions';
import {
  computeVisibleProjectIndices,
  findDirectionalVisibleProjectIndex,
} from '../project-grouping';

export const isMac = navigator.platform.toUpperCase().includes('MAC');

export function useKeybindings() {
  const { projects, activeProjectIndex, activeProjectId, hideDisconnected, settings } = useStore();
  const bindings = settings.keybindings;
  const doubleShift = useRef(createDoubleShift()).current;
  const previousControlFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Build reverse map: combo → action
    const comboToAction = new Map<string, KeybindingAction>();
    for (const [action, combo] of Object.entries(bindings)) {
      if (combo) comboToAction.set(combo, action as KeybindingAction);
    }
    // mod+1~9 → switchTab_N
    for (let n = 1; n <= 9; n++) {
      comboToAction.set(`mod+${n}`, `switchTab_${n}` as KeybindingAction);
    }
    const visibleProjectIndices = computeVisibleProjectIndices(projects, hideDisconnected);
    const navigateVisibleProject = (direction: -1 | 1) => () => {
      const nextIndex = findDirectionalVisibleProjectIndex(
        visibleProjectIndices,
        activeProjectIndex,
        direction,
      );
      if (nextIndex !== null) setActiveProject(nextIndex);
    };

    const numberedTabAction = (number: number) => {
      const project = projects[activeProjectIndex];
      const index = number - 1;
      return project?.tabs[index] ? () => setActiveTab(activeProjectIndex, index) : null;
    };
    const unsubscribe = window.shelfApi.web.onSwitchTab(number => {
      if (!getUiSliceSnapshot().appExitPreparing) numberedTabAction(number)?.();
    });
    const focusWorkspaceControls = () => {
      const controls = Array.from(document.querySelectorAll<HTMLElement>(WORKSPACE_CONTROL_SELECTOR))
        .filter(control => control.getClientRects().length > 0 && !control.closest('[inert], [aria-hidden="true"]')
          && !control.matches(':disabled') && getComputedStyle(control).visibility === 'visible');
      const active = document.activeElement;
      const current = controls.findIndex(control => control === active);
      if (controls.length === 0) return;
      if (current === -1) previousControlFocus.current = active instanceof HTMLElement ? active : null;
      controls[(current + 1) % controls.length]?.focus();
    };

    const leaveWorkspaceControls = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || hasRendererOverlay()) return;
      const active = document.activeElement;
      if (!active?.matches(WORKSPACE_CONTROL_SELECTOR)) return;
      const previous = previousControlFocus.current;
      previousControlFocus.current = null;
      if (previous?.isConnected && previous.getClientRects().length > 0) previous.focus();
      if (active === document.activeElement && active instanceof HTMLElement) active.blur();
      event.preventDefault();
    };

    function resolveAction(raw: string): (() => void) | null {
      const [action, ...params] = (raw as string).split('_');
      const activeProject = projects[activeProjectIndex];
      switch (action) {
        case 'toggleProjectList': return toggleProjectList;
        case 'openSettings':   return () => toggleSettings();
        case 'search':         return toggleSearch;
        case 'openCommandPicker': return activeProject ? () => toggleCommandPicker() : null;
        case 'toggleDevTools':   return () => toggleRightSidebar('devtools');
        case 'toggleNotes':      return activeProject ? () => toggleRightSidebar('notes') : null;
        case 'toggleSkills':     return () => toggleRightSidebar('skills');
        case 'toggleMcp':        return () => toggleRightSidebar('mcp');
        case 'toggleBackup':     return () => toggleRightSidebar('backup');
        case 'toggleAutopilot':  return () => toggleRightSidebar('autopilot');
        case FOCUS_WORKSPACE_CONTROLS_ACTION: return hasRendererOverlay() ? null : focusWorkspaceControls;
        case TERMINAL_JUMP_ACTION.previous: return hasRendererOverlay() ? null : terminalJumpForFocus('previous');
        case TERMINAL_JUMP_ACTION.next: return hasRendererOverlay() ? null : terminalJumpForFocus('next');
        case TERMINAL_JUMP_ACTION.failure: return hasRendererOverlay() ? null : terminalJumpForFocus('failure');
        case 'quickNote':        return activeProjectId ? () => openQuickNote(activeProjectId) : null;
        case TOGGLE_CONNECTED_FILTER_ACTION: return toggleHideDisconnected;
        case 'newProject':     return () => emit(Events.OPEN_FOLDER_PICKER);
        case 'prevProject':    return navigateVisibleProject(-1);
        case 'nextProject':    return navigateVisibleProject(1);
        case 'removeProject':   return activeProject && activeProjectId ? () => emit(Events.CONFIRM_REMOVE_PROJECT, activeProjectId) : null;
        case 'newTab':         return activeProject && activeProjectId ? () => emit(Events.NEW_TAB, activeProjectId) : null;
        case 'toggleSplitRight': return activeProject && activeProjectId ? () => emit(Events.TOGGLE_SPLIT, activeProjectId) : null;
        case 'prevTab':        return activeProject ? () => setActiveTab(activeProjectIndex, Math.max(0, activeProject.activeTabIndex - 1)) : null;
        case 'nextTab':        return activeProject ? () => setActiveTab(activeProjectIndex, Math.min(activeProject.tabs.length - 1, activeProject.activeTabIndex + 1)) : null;
        case 'switchTab': return numberedTabAction(Number(params[0]));
        default: return null;
      }
    }
    const handler = (e: KeyboardEvent) => {
      if (getUiSliceSnapshot().appExitPreparing) {
        doubleShift.reset();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const recording = document.activeElement?.matches('.keybinding-btn.recording');
      if (bindings[SEARCH_EVERYWHERE_ACTION] === DOUBLE_SHIFT) {
        if (recording || (e.key === 'Shift' && hasRendererOverlay())) doubleShift.reset();
        else doubleShift.input(e, true, performance.now());
      }
      if (recording) return;
      const raw = comboToAction.get(keyCombo(e, isMac));
      if (!raw) return;
      if (raw === SEARCH_EVERYWHERE_ACTION) {
        if (e.isComposing || e.keyCode === 229 || e.repeat || hasRendererOverlay()) return;
        e.preventDefault();
        e.stopPropagation();
        setSearchEverywhereVisible(true);
        return;
      }
      const modal = document.querySelector(OPEN_SHELF_MODAL_SURFACE);
      if (raw === 'toggleAttentionQueue') {
        const ownModal = modal?.classList.contains(ATTENTION_SURFACE);
        const blocked = ownModal
          ? document.querySelectorAll(OPEN_SHELF_MODAL_SURFACE).length > 1
          : hasRendererOverlay();
        const action = attentionShortcutAction(e, blocked);
        if (action === 'pass') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (action === 'toggle') window.dispatchEvent(new Event(TOGGLE_ATTENTION_EVENT));
        return;
      }
      if (modal?.querySelector('.command-picker') && raw === 'openCommandPicker') {
        e.preventDefault();
        toggleCommandPicker();
        return;
      }
      if (modal && !modal.hasAttribute('data-workspace-shortcuts')
        && !(modal.classList.contains('agent-clear-history-dialog') && /^switchTab_[1-9]$/.test(raw))) return;
      const fn = raw === TERMINAL_SELECTION_DRAFT_ACTION
        ? (terminalSelectionShortcutAllowed(e, hasRendererOverlay()) ? terminalSelectionDraftForFocus() : null)
        : resolveAction(raw);

      if (fn) {
        e.preventDefault();
        e.stopPropagation();
        fn();
      }
    };

    const release = (event: KeyboardEvent) => {
      if (bindings[SEARCH_EVERYWHERE_ACTION] !== DOUBLE_SHIFT || (event.key === 'Shift' && hasRendererOverlay())
        || getUiSliceSnapshot().appExitPreparing || document.activeElement?.matches('.keybinding-btn.recording')) {
        doubleShift.reset();
      } else if (doubleShift.input(event, false, performance.now())) {
        setSearchEverywhereVisible(true);
      }
    };
    const stopSearchOpen = window.shelfApi.searchEverywhere.onOpen(() => {
      if (!hasRendererOverlay() && !getUiSliceSnapshot().appExitPreparing) setSearchEverywhereVisible(true);
    });
    window.addEventListener('keyup', release, true);
    window.addEventListener('compositionstart', doubleShift.reset, true);
    window.addEventListener('blur', doubleShift.reset);
    window.addEventListener('keydown', handler, true);
    window.addEventListener('keydown', leaveWorkspaceControls);
    return () => {
      unsubscribe();
      stopSearchOpen();
      window.removeEventListener('keyup', release, true);
      window.removeEventListener('compositionstart', doubleShift.reset, true);
      window.removeEventListener('blur', doubleShift.reset);
      window.removeEventListener('keydown', handler, true);
      window.removeEventListener('keydown', leaveWorkspaceControls);
    };
  }, [projects, activeProjectIndex, activeProjectId, hideDisconnected, bindings, doubleShift]);
}

// Utility: convert a combo string to display label
export function comboToLabel(combo: string): string {
  return formatCombo(combo, isMac);
}

// Utility: record a key combo from a KeyboardEvent (for the settings UI)
export function recordCombo(e: KeyboardEvent): string | null {
  // Ignore bare modifier presses
  if (isModifierKey(e.key)) return null;
  return keyCombo(e, isMac);
}
