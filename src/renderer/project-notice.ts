export const PROJECT_NOTICE_AUTO_DISMISS_MS = 6000;

export interface ProjectNotice {
  id: string;
  projectId: string;
  message: string;
  severity: 'success' | 'warning';
}

export type ProjectNoticeInput = Omit<ProjectNotice, 'id'>;

export function createProjectNotice(input: ProjectNoticeInput, id: string): ProjectNotice {
  return { ...input, id };
}

export function showProjectNoticeState(_current: ProjectNotice | null, next: ProjectNotice): ProjectNotice {
  return next;
}

export function dismissProjectNoticeState(current: ProjectNotice | null, id?: string): ProjectNotice | null {
  if (!current) return null;
  if (id && current.id !== id) return current;
  return null;
}
