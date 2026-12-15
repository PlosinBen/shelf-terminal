import { SEARCH_EVERYWHERE_ACTION } from '@shared/search-everywhere';
import React from 'react';
import { moveMenuFocus } from '../../utils/renderer-overlay';
import { comboToLabel } from '../../hooks/useKeybindings';
import { TERMINAL_JUMP_ACTION, TERMINAL_SELECTION_DRAFT_ACTION } from '@shared/terminal-shell-integration';
import {
  FOCUS_WORKSPACE_CONTROLS_ACTION,
  TOGGLE_CONNECTED_FILTER_ACTION,
  type AppSettings,
  type KeybindingAction,
} from '@shared/types';

const ACTION_LABELS: Record<KeybindingAction, string> = {
  toggleProjectList: 'Toggle Project List',
  newProject: 'New Project',
  removeProject: 'Remove Project',
  newTab: 'New Tab',
  prevProject: 'Previous Project',
  nextProject: 'Next Project',
  prevTab: 'Previous Tab',
  nextTab: 'Next Tab',
  openSettings: 'Settings',
  search: 'Search',
  [SEARCH_EVERYWHERE_ACTION]: 'Search Everywhere',
  toggleSplitRight: 'Split Right',
  [TOGGLE_CONNECTED_FILTER_ACTION]: 'Toggle Connected Filter',
  openCommandPicker: 'Quick Commands',
  toggleDevTools: 'Dev Tools',
  toggleNotes: 'Notes',
  toggleSkills: 'Skills',
  toggleMcp: 'MCP',
  toggleBackup: 'Backup',
  toggleAutopilot: 'Autopilot',
  toggleAttentionQueue: '開關待處理清單',
  [FOCUS_WORKSPACE_CONTROLS_ACTION]: 'Focus workspace controls',
  quickNote: 'Quick Note',
  [TERMINAL_JUMP_ACTION.previous]: 'Terminal: Previous Command',
  [TERMINAL_JUMP_ACTION.next]: 'Terminal: Next Command',
  [TERMINAL_JUMP_ACTION.failure]: 'Terminal: Previous Failed Command',
  [TERMINAL_SELECTION_DRAFT_ACTION]: 'Add terminal selection to Agent draft',
};

interface Props {
  draft: AppSettings;
  onSave: () => void;
  onExit: () => void;
  recordingAction: KeybindingAction | null;
  setRecordingAction: (action: KeybindingAction | null) => void;
}

export function ShortcutsSettingsTab({ draft, recordingAction, setRecordingAction, onSave, onExit }: Props) {
  return (
    <div className="settings-shortcuts" onKeyDown={event => {
      if (recordingAction || event.nativeEvent.isComposing) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onSave();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onExit();
        return;
      }
      moveMenuFocus(event);
    }}>
      {(Object.keys(ACTION_LABELS) as KeybindingAction[]).map((action) => (
        <div className="settings-group" key={action}>
          <label className="settings-label" htmlFor={`settings-shortcut-${action}`}>{ACTION_LABELS[action]}</label>
          <button
            id={`settings-shortcut-${action}`}
            aria-description={recordingAction === action ? (action === SEARCH_EVERYWHERE_ACTION
              ? 'Press Shift twice or enter a key combo. Backspace clears and Escape cancels.'
              : 'Press a key combo, Backspace to clear, or Escape to cancel.')
              : (comboToLabel(draft.keybindings[action]) || 'Unbound')}
            className={`keybinding-btn ${recordingAction === action ? 'recording' : ''}`}
            onClick={() => setRecordingAction(recordingAction === action ? null : action)}
          >
            {recordingAction === action
              ? (action === SEARCH_EVERYWHERE_ACTION ? 'Press keys or Shift twice…' : 'Press key combo...')
              : (comboToLabel(draft.keybindings[action]) || 'Unbound')}
          </button>
        </div>
      ))}
    </div>
  );
}
