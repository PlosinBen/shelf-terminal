import { SEARCH_EVERYWHERE_ACTION } from './search-everywhere';
import { FOCUS_WORKSPACE_CONTROLS_ACTION, TOGGLE_CONNECTED_FILTER_ACTION, type AppSettings, type KeybindingConfig } from './types';
import { LOCAL_WINDOWS_TERMINAL_SHELL } from './terminal-shell';
import { DEFAULT_NOTES_TRASH_RETENTION_DAYS } from './notes-trash';
import { TERMINAL_JUMP_ACTION, TERMINAL_SELECTION_DRAFT_ACTION } from './terminal-shell-integration';

export const DEFAULT_KEYBINDINGS: KeybindingConfig = {
  toggleProjectList: 'mod+shift+b',
  newProject: 'mod+o',
  removeProject: 'mod+w',
  newTab: 'mod+t',
  prevProject: 'mod+ArrowUp',
  nextProject: 'mod+ArrowDown',
  prevTab: 'mod+shift+[',
  nextTab: 'mod+shift+]',
  openSettings: 'mod+,',
  search: 'mod+f',
  [SEARCH_EVERYWHERE_ACTION]: 'mod+shift+f',
  toggleSplitRight: 'mod+shift+\\',
  [TOGGLE_CONNECTED_FILTER_ACTION]: 'mod+\\',
  openCommandPicker: 'mod+p',
  toggleDevTools: 'mod+shift+d',
  toggleNotes: 'mod+shift+n',
  toggleSkills: '',
  toggleMcp: '',
  toggleBackup: '',
  toggleAutopilot: '',
  toggleAttentionQueue: '',
  [FOCUS_WORKSPACE_CONTROLS_ACTION]: 'mod+shift+F6',
  quickNote: 'mod+n',
  [TERMINAL_JUMP_ACTION.previous]: '',
  [TERMINAL_JUMP_ACTION.next]: '',
  [TERMINAL_JUMP_ACTION.failure]: '',
  [TERMINAL_SELECTION_DRAFT_ACTION]: '',
};

export const DEFAULT_AGENT_MESSAGE_GAP = 2;
export const DEFAULT_COMMAND_PREVIEW_LINES = 16;
export const DEFAULT_MAX_PROJECT_WINDOWS = 3;

export function validMaxProjectWindows(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function validCommandPreviewLines(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export const DEFAULT_SETTINGS: AppSettings = {
  localWindowsTerminalShell: LOCAL_WINDOWS_TERMINAL_SHELL.auto,
  agentMessageGap: DEFAULT_AGENT_MESSAGE_GAP,
  commandPreviewLines: DEFAULT_COMMAND_PREVIEW_LINES,
  fontSize: 14,
  fontFamily: 'Menlo, Monaco, "Courier New", monospace',
  interfaceFontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  themeName: 'catppuccin-mocha',
  scrollback: 5000,
  notesTrashRetentionDays: DEFAULT_NOTES_TRASH_RETENTION_DAYS,
  defaultMaxTabs: 5,
  maxProjectWindows: DEFAULT_MAX_PROJECT_WINDOWS,
  keybindings: { ...DEFAULT_KEYBINDINGS },
  logLevel: 'error' as const,
  showMemoryUsage: false,
  maxUploadSizeMB: 50,
  agentInMemoryMaxMessages: 500,
  agentHistorySaveThrottleMs: 5000,
  sidebarWidth: 220,
  agentIdleTeardownMinutes: 0,
};
