import { PROJECT_WINDOW_SHELL_ACTIONS, PROJECT_WINDOW_TAB_ACTIONS, type ProjectWindowShellAction, type ProjectWindowTabAction } from '@shared/project-windows';
import { projectWindowId } from '../project-window-role';
import { useEffect } from 'react';
import {
  toggleProjectList,
  toggleSettings,
  toggleSearch,
  toggleCommandPicker,
  toggleRightSidebar,
  openQuickNote,
  setActiveProject,
  setActiveTab,
  toggleHideDisconnected,
  useStore,
  getUiSliceSnapshot,
} from '../store';
import { emit, Events } from '../events';
import { TOGGLE_CONNECTED_FILTER_ACTION, type KeybindingAction } from '@shared/types';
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

  useEffect(() => {
    // Build reverse map: combo → action
    const comboToAction = new Map<string, KeybindingAction>();
    for (const [action, combo] of Object.entries(bindings)) {
      comboToAction.set(combo, action as KeybindingAction);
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
    function resolveAction(raw: string): (() => void) | null {
      const [action, ...params] = (raw as string).split('_');
      const activeProject = projects[activeProjectIndex];
      switch (action) {
        case 'toggleProjectList': return toggleProjectList;
        case 'openSettings':   return toggleSettings;
        case 'search':         return toggleSearch;
        case 'openCommandPicker': return activeProject ? toggleCommandPicker : null;
        case 'toggleDevTools':   return () => toggleRightSidebar('devtools');
        case 'toggleNotes':      return activeProject ? () => toggleRightSidebar('notes') : null;
        case 'togglePm':         return () => toggleRightSidebar('pm');
        case 'quickNote':        return activeProject ? openQuickNote : null;
        case TOGGLE_CONNECTED_FILTER_ACTION: return toggleHideDisconnected;
        case 'newProject':     return () => emit(Events.OPEN_FOLDER_PICKER);
        case 'prevProject':    return navigateVisibleProject(-1);
        case 'nextProject':    return navigateVisibleProject(1);
        case 'removeProject':   return activeProject && activeProjectId ? () => emit('confirm-remove-project', activeProjectId) : null;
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
      const raw = comboToAction.get(eventToCombo(e));
      if (!raw) return;
      const remote = activeProjectId ? projectWindows.get(activeProjectId) : undefined;
      let fn: (() => void) | null;
      if (projectWindowId && PROJECT_WINDOW_SHELL_ACTIONS.some(action => action === raw)) {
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

    window.addEventListener('keydown', handler, true);
    return () => {
      unsubscribe();
      offKeyAction();
      window.removeEventListener('keydown', handler, true);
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
