import type { ConnectionHealth } from './types';

export const PROJECT_WINDOW_PRELOAD_ARGUMENT = '--shelf-project-window';
export const PROJECT_WINDOW_QUERY = 'detachedProject';

export interface ProjectWindowSnapshot {
  runtime: unknown;
  agents: unknown;
  drafts: unknown;
  terminalTabIds: string[];
  health?: Array<[string, ConnectionHealth]>;
}
