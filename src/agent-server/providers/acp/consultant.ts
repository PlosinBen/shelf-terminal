import { NOTES_TRASH_MCP } from '@shared/notes-trash';
import { NOTES_TOOL } from '@shared/markdown-note';
import { CONSULTANT_SHELF_TOOLS, CONSULTATION_TOOL } from '@shared/agent-consultation';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk/unstable';

export function consultantPlanMode(modes: { availableModes: readonly { id: string }[] } | undefined): string | undefined {
  return modes?.availableModes.find(({ id }) => id === 'plan'
    || id === 'https://agentclientprotocol.com/protocol/session-modes#plan')?.id;
}

export function decideConsultantPermission({ toolCall, options }: RequestPermissionRequest): RequestPermissionResponse {
  // Treat namespaced MCP calls as MCP even when the provider labels one as read.
  // ACP execute can have side effects regardless of the displayed tool name.
  const name = toolCall.name ?? toolCall.title ?? '';
  const shelfTool = CONSULTANT_SHELF_TOOLS.some(tool => name === tool
    || name === `mcp__${SHELF_MCP_SERVER_NAME}__${tool}`
    || name === `mcp_${SHELF_MCP_SERVER_NAME}_${tool}`
    || name === `${SHELF_MCP_SERVER_NAME}-${tool}`);
  const shelfName = Object.values<string>(NOTES_TOOL).includes(name) || Object.values<string>(CONSULTATION_TOOL).includes(name)
    || Object.values(NOTES_TRASH_MCP).some(tool => tool.name === name);
  const nativeRead = !shelfName && !name.startsWith('mcp_') && !name.startsWith(`${SHELF_MCP_SERVER_NAME}-`)
    && (toolCall.kind === 'read' || toolCall.kind === 'search');
  const allow = shelfTool
    ? toolCall.kind == null || ['read', 'search', 'other'].includes(toolCall.kind)
    : nativeRead;
  const option = options.find(item => item.kind === (allow ? 'allow_once' : 'reject_once'));
  return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
}
