import { WORKTREE_MODAL_KEY_EVENT } from '../utils/workspace-tab';
import { PROJECT_WINDOW_SHELL_ACTIONS, PROJECT_WINDOW_TAB_ACTIONS, type ProjectWindowShellAction, type ProjectWindowTabAction } from '@shared/project-windows';
import { projectWindowId } from '../project-window-role';
import { useEffect, useRef } from 'react';
import {
  toggleProjectList,
  toggleSearch,
  toggleCommandPicker,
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
import { openShelfModal } from '../shelf-modal';
import { OPEN_SHELF_MODAL_SURFACE, SHELF_MODAL } from '@shared/shelf-modal';
import { WORKSPACE_CONTROL_SELECTOR } from '../utils/workspace-controls';
import { formatCombo } from '../utils/format-keybinding';
import {
  computeVisibleProjectIndices,
  findDirectionalVisibleProjectIndex,
} from '../project-grouping';

export const isMac = navigator.platform.toUpperCase().includes('MAC');

function isModifierKey(key: string): boolean {
  return ['Meta', 'Control', 'Shift', 'Alt'].includes(key);
}

function eventToCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push('mod');
  if (e.shiftKey) parts.push('shift');
  if (e.altKey) parts.push('alt');

  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (!isModifierKey(e.key)) {
    parts.push(key);
  }
  return parts.join('+');
}

export function useKeybindings() {
  const { projectWindows, projects, activeProjectIndex, activeProjectId, hideDisconnected, settings } = useStore();
  const bindings = settings.keybindings;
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
      if (projectWindowId && current + 1 >= controls.length) {
        window.shelfApi.projectWindow.shellAction(FOCUS_WORKSPACE_CONTROLS_ACTION);
        return;
      }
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
        case 'openSettings':   return () => void openShelfModal(SHELF_MODAL.settings);
        case 'search':         return toggleSearch;
        case 'openCommandPicker': return activeProject ? () => void openShelfModal(SHELF_MODAL.commandPicker) : null;
        case 'toggleDevTools':   return () => toggleRightSidebar('devtools');
        case 'toggleNotes':      return activeProject ? () => toggleRightSidebar('notes') : null;
        case 'togglePm':         return () => toggleRightSidebar('pm');
        case 'toggleSkills':     return () => toggleRightSidebar('skills');
        case 'toggleMcp':        return () => toggleRightSidebar('mcp');
        case 'toggleBackup':     return () => toggleRightSidebar('backup');
        case 'toggleAutopilot':  return () => toggleRightSidebar('autopilot');
        case FOCUS_WORKSPACE_CONTROLS_ACTION: return hasRendererOverlay() ? null : focusWorkspaceControls;
        case 'quickNote':        return activeProjectId ? () => void openShelfModal(SHELF_MODAL.quickNote, activeProjectId) : null;
        case TOGGLE_CONNECTED_FILTER_ACTION: return toggleHideDisconnected;
        case 'newProject':     return () => void openShelfModal(SHELF_MODAL.newProject);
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
    const offKeyAction = window.shelfApi.projectWindow.onKeyAction(!!projectWindowId, action => {
      if (!getUiSliceSnapshot().appExitPreparing) resolveAction(action)?.();
    });
    const handler = (e: KeyboardEvent) => {
      if (getUiSliceSnapshot().appExitPreparing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (document.activeElement?.matches('.keybinding-btn.recording')) return;
      const raw = comboToAction.get(eventToCombo(e));
      if (!raw) return;
      const modal = document.querySelector(OPEN_SHELF_MODAL_SURFACE);
      if (modal?.querySelector('.command-picker') && raw === 'openCommandPicker') {
        e.preventDefault();
        toggleCommandPicker();
        return;
      }
      if (modal && !modal.hasAttribute('data-workspace-shortcuts')
        && !(modal.classList.contains('agent-clear-history-dialog') && /^switchTab_[1-9]$/.test(raw))) return;
      const remote = activeProjectId ? projectWindows.get(activeProjectId) : undefined;
      let fn: (() => void) | null;
      if (projectWindowId && raw !== FOCUS_WORKSPACE_CONTROLS_ACTION && PROJECT_WINDOW_SHELL_ACTIONS.some(action => action === raw)) {
        fn = () => window.shelfApi.projectWindow.shellAction(raw as ProjectWindowShellAction);
      } else if (remote && activeProjectId && (PROJECT_WINDOW_TAB_ACTIONS.some(action => action === raw) || /^switchTab_[1-9]$/.test(raw))) {
        fn = remote.detached ? null : () => window.shelfApi.projectWindow.tabAction(activeProjectId, raw as ProjectWindowTabAction);
      } else fn = resolveAction(raw);

      if (fn) {
        e.preventDefault();
        e.stopPropagation();
        fn();
      }
    };

    const handleWorktreeKey = (event: Event) => handler((event as CustomEvent<KeyboardEvent>).detail);
    window.addEventListener(WORKTREE_MODAL_KEY_EVENT, handleWorktreeKey);
    window.addEventListener('keydown', handler, true);
    window.addEventListener('keydown', leaveWorkspaceControls);
    return () => {
      unsubscribe();
      offKeyAction();
      window.removeEventListener(WORKTREE_MODAL_KEY_EVENT, handleWorktreeKey);
      window.removeEventListener('keydown', handler, true);
      window.removeEventListener('keydown', leaveWorkspaceControls);
    };
  }, [projects, activeProjectIndex, activeProjectId, hideDisconnected, bindings, projectWindows]);
}

// Utility: convert a combo string to display label
export function comboToLabel(combo: string): string {
  return formatCombo(combo, isMac);
}

// Utility: record a key combo from a KeyboardEvent (for the settings UI)
export function recordCombo(e: KeyboardEvent): string | null {
  // Ignore bare modifier presses
  if (isModifierKey(e.key)) return null;
  return eventToCombo(e);
}
