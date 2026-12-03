import type { ProjectId } from './projects';
import type { TabType } from './types';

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
} as const;

export interface ProjectWindowCommand {
  kind: typeof PROJECT_WINDOW_COMMAND[keyof typeof PROJECT_WINDOW_COMMAND];
  password?: string;
}

export const PROJECT_WINDOW_SHELL_ACTIONS = [
  'toggleProjectList', 'openSettings', 'toggleDevTools', 'toggleNotes', 'togglePm',
  'quickNote', 'toggleConnectedFilter', 'newProject', 'prevProject', 'nextProject', 'removeProject',
] as const;
export type ProjectWindowShellAction = typeof PROJECT_WINDOW_SHELL_ACTIONS[number];

export const PROJECT_WINDOW_TAB_ACTIONS = [
  'newTab', 'toggleSplitRight', 'prevTab', 'nextTab', 'search', 'openCommandPicker',
] as const;
export type ProjectWindowTabAction = typeof PROJECT_WINDOW_TAB_ACTIONS[number] | `switchTab_${number}`;
