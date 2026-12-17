import { CONSULTATION_TOOL } from '@shared/agent-consultation';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk/unstable';

export function consultantPlanMode(modes: { availableModes: readonly { id: string }[] } | undefined): string | undefined {
  return modes?.availableModes.find(({ id }) => id === 'plan'
    || id === 'https://agentclientprotocol.com/protocol/session-modes#plan')?.id;
}

export function decideConsultantPermission({ toolCall, options }: RequestPermissionRequest): RequestPermissionResponse {
  // ACP execute covers arbitrary commands, including commands with invisible
  // side effects. Only the protocol's read/search kinds and Shelf submission
  // qualify for automatic approval.
  const name = toolCall.name ?? toolCall.title;
  const isSubmission = name === CONSULTATION_TOOL.SUBMIT
    || name === `mcp__${SHELF_MCP_SERVER_NAME}__${CONSULTATION_TOOL.SUBMIT}`
    || name === `mcp_${SHELF_MCP_SERVER_NAME}_${CONSULTATION_TOOL.SUBMIT}`;
  const allow = toolCall.kind === 'read' || toolCall.kind === 'search'
    || (isSubmission && (toolCall.kind === 'other' || toolCall.kind == null));
  const option = options.find(item => item.kind === (allow ? 'allow_once' : 'reject_once'));
  return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
}
