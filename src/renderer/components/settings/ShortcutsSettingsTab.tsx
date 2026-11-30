import React from 'react';
import { comboToLabel } from '../../hooks/useKeybindings';
import {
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
  toggleSplitRight: 'Split Right',
  [TOGGLE_CONNECTED_FILTER_ACTION]: 'Toggle Connected Filter',
  openCommandPicker: 'Quick Commands',
  toggleDevTools: 'Dev Tools',
  toggleNotes: 'Notes',
  togglePm: 'PM Agent',
  quickNote: 'Quick Note',
};

interface Props {
  draft: AppSettings;
  recordingAction: KeybindingAction | null;
  setRecordingAction: (action: KeybindingAction | null) => void;
}

export function ShortcutsSettingsTab({ draft, recordingAction, setRecordingAction }: Props) {
  return (
    <>
      {(Object.keys(ACTION_LABELS) as KeybindingAction[]).map((action) => (
        <div className="settings-group" key={action}>
          <label className="settings-label" htmlFor={`settings-shortcut-${action}`}>{ACTION_LABELS[action]}</label>
          <button
            id={`settings-shortcut-${action}`}
            aria-description={recordingAction === action ? 'Press key combo' : comboToLabel(draft.keybindings[action])}
            className={`keybinding-btn ${recordingAction === action ? 'recording' : ''}`}
            onClick={() => setRecordingAction(recordingAction === action ? null : action)}
          >
            {recordingAction === action
              ? 'Press key combo...'
              : comboToLabel(draft.keybindings[action])}
          </button>
        </div>
      ))}
    </>
  );
}
