import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { BOARD_TOOL } from '@shared/agent-message-board';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import type { OutgoingMessage } from '../types';

/** Copilot formats the opening MCP title as <server>-<tool>; ACP itself does not guarantee this. */
export function translateBoardPresentation(update: SessionUpdate): OutgoingMessage[] | undefined {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return undefined;
  if (update.kind !== 'other' || update.title !== `${SHELF_MCP_SERVER_NAME}-${BOARD_TOOL.POST}`) return undefined;
  return update.status === 'failed' ? [{
    type: 'message', msgId: update.toolCallId, msgType: 'fold_code', label: 'Agent Board',
    errorMessage: 'Board message could not be saved',
  }] : [];
}
