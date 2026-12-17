import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import type { ReadonlyProjectRuntime } from '../store-projects';
import type { BoardRecord } from '@shared/agent-message-board';

export function legacyBoardNotes(projectId: string, scope: BoardRecord['scope']) {
  return window.shelfApi.agentBoard.list(projectId, scope);
}

export function legacyBoardNote(projectId: string, id: string, scope: BoardRecord['scope']) {
  return window.shelfApi.agentBoard.get(projectId, id).then(record => {
    if (record.scope !== scope) throw new Error('This note is unavailable.');
    return record;
  });
}

export function noteSourceDetails(source: RootMarkdownNoteSummary['source'] | undefined, projects: readonly ReadonlyProjectRuntime[]) {
  const project = projects.find(item => item.id === source?.projectId);
  const viewId = source?.viewId ?? source?.sessionId;
  const savedName = viewId ? project?.agentViews[viewId]?.name?.trim() : undefined;
  const tab = viewId && project?.tabs.find(item => item.type === 'agent' && item.sessionId === viewId);
  return {
    author: savedName || (tab ? tab.label : undefined),
    sourceProject: project?.name ?? (source?.projectId ? 'Unavailable project' : undefined),
  };
}
