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
