import type { ProjectId } from './projects';
import type { DocumentSource } from './link-open-intent';
import { FOCUS_WORKSPACE_CONTROLS_ACTION, type AgentProvider, type ConnectionHealth, type TabType } from './types';

export const E2E_BACKGROUND_WINDOWS_SWITCH = 'shelf-e2e-background-windows';
export const E2E_PROJECT_STARTUP_TIMEOUT_VAR = 'SHELF_E2E_PROJECT_STARTUP_TIMEOUT_MS';

export interface ProjectWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProjectWindowTab {
  id: string;
  label: string;
  type: TabType;
  hasUnread: boolean;
  sessionId?: string;
  activity?: 'idle' | 'running';
  health?: ConnectionHealth;
}

export interface ProjectWindowRuntime {
  tabs: ProjectWindowTab[];
  activeTabIndex: number;
  splitTabId: string | null;
}

export interface ProjectWindowState {
  projectId: ProjectId;
  detached: boolean;
  runtime: ProjectWindowRuntime | null;
}

export const PROJECT_WINDOW_COMMAND = {
  connect: 'connect',
  disconnect: 'disconnect',
  openTab: 'open-tab',
  reportWorktreeError: 'report-worktree-error',
} as const;

export interface ProjectWindowChatStage {
  text: string;
  images: string[];
}

export interface ProjectWindowWebTab {
  url?: string;
  name?: string;
  partition?: string;
  documentSource?: DocumentSource;
  returnTabId?: string;
}

export type ProjectWindowTabRequest =
  | { kind: 'terminal' }
  | { kind: 'agent'; provider: AgentProvider }
  | ({ kind: 'web' } & ProjectWindowWebTab);

export type ProjectWindowCommand =
  | { kind: typeof PROJECT_WINDOW_COMMAND.connect; webOnly?: boolean }
  | { kind: typeof PROJECT_WINDOW_COMMAND.disconnect }
  | { kind: typeof PROJECT_WINDOW_COMMAND.openTab; tab: ProjectWindowTabRequest }
  | { kind: typeof PROJECT_WINDOW_COMMAND.reportWorktreeError; tabId: string; text: string };

export const PROJECT_WINDOW_SHELL_ACTIONS = [
  'toggleProjectList', 'toggleDevTools', 'toggleNotes',
  'toggleSkills', 'toggleMcp', 'toggleBackup', 'toggleAutopilot', FOCUS_WORKSPACE_CONTROLS_ACTION,
  'toggleConnectedFilter', 'prevProject', 'nextProject', 'removeProject',
] as const;
export type ProjectWindowShellAction = typeof PROJECT_WINDOW_SHELL_ACTIONS[number];

export const PROJECT_WINDOW_TAB_ACTIONS = [
  'newTab', 'toggleSplitRight', 'prevTab', 'nextTab', 'search', 'openCommandPicker',
] as const;
export type ProjectWindowTabAction = typeof PROJECT_WINDOW_TAB_ACTIONS[number] | `switchTab_${number}`;
