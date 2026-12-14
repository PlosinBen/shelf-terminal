import { EXECUTION_STATE as ES, readAgentExecution, isExecutionPending } from '@shared/agent-execution';
import type { AgentMsg } from '@shared/agent-history';
import { detachedProjectId } from '../project-window-state';
import { migrateLegacyAgentHistory } from './agent-history-migration';

let migration: Promise<void> | undefined;

export function initializeAgentHistory(): Promise<void> {
  migration ??= (async () => {
    const api = window.shelfApi.agentHistory;
    if (await api.getMigrationStatus()) return;
    if (detachedProjectId) throw new Error('Agent history migration must finish in the Shelf main window');
    await migrateLegacyAgentHistory(api, window.indexedDB);
  })().catch(error => {
    migration = undefined;
    throw error;
  });
  return migration;
}

/**
 * If we crashed / were closed mid-tool-call, an in-flight fold_* card may
 * have been persisted without body/errorMessage. On reload that card would
 * render forever as "running"; patch a synthetic errorMessage so the user
 * sees what happened.
 */
function reviveOrphanPending(msg: AgentMsg): AgentMsg {
  if (msg.type === 'fold_code' && msg.execution !== undefined) {
    const checked = readAgentExecution(msg.execution);
    if (checked.anomaly) console.warn(checked.anomaly, { msgId: msg.id });
    const execution = checked.execution!;
    return { ...msg, execution: isExecutionPending(execution) ? { state: ES.UNKNOWN } : execution };
  }
  if ((msg.type === 'fold_text' || msg.type === 'fold_code'
       || msg.type === 'fold_markdown' || msg.type === 'fold_diff')
       && !msg.body && !msg.errorMessage) {
    return { ...msg, errorMessage: 'Session ended before completion' } as AgentMsg;
  }
  return msg;
}

export async function loadAgentMessagesLatest(sessionId: string, limit: number): Promise<AgentMsg[]> {
  if (limit <= 0) return [];
  await initializeAgentHistory();
  return (await window.shelfApi.agentHistory.loadLatest(sessionId, limit)).map(reviveOrphanPending);
}

export async function saveAgentMessagesDelta(sessionId: string, dirty: AgentMsg[], deletedIds?: Set<string>): Promise<void> {
  if (!dirty.length && !deletedIds?.size) return;
  await initializeAgentHistory();
  await window.shelfApi.agentHistory.saveDelta(sessionId, dirty, [...(deletedIds ?? [])]);
}

export async function clearAgentSession(sessionId: string): Promise<void> {
  await initializeAgentHistory();
  await window.shelfApi.agentHistory.clearSession(sessionId);
}
