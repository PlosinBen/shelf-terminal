import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { isAgentSendBlockedByConnection } from './agent-connection-recovery';
import { enqueuePendingSend } from './agentTabStore';
import { emitAgent } from './events';
import { getProjectById } from './store';
import { getUiSliceSnapshot } from './store-ui';

export function reportWorktreeError(projectId: string, tabId: string, text: string): void {
  if (getUiSliceSnapshot().appExitPreparing) throw new Error('Shelf is preparing to exit');
  const project = getProjectById(projectId);
  if (!project?.tabs.some(tab => tab.id === tabId && tab.type === 'agent')) {
    throw new Error('Project Agent is unavailable');
  }
  if (isAgentSendBlockedByConnection(tabId)) {
    throw new Error('Reconnect the Agent View and try again.');
  }
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: text });
  if (!built.ok) throw new Error(String(built.error));
  enqueuePendingSend(tabId, built.message.msgId, text, undefined, undefined, built.message);
  emitAgent('agent:send', { tabId, inputMessage: built.message });
}
