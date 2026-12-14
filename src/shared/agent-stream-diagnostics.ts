export const AGENT_STREAM_LOG_TAG = 'antigravity-stream';

export interface AgentStreamDiagnostic {
  sessionId: string;
  runId: string;
  executionId?: string;
}

export function parseAgentStreamDiagnostic(value: unknown): AgentStreamDiagnostic | undefined {
  if (!value || typeof value !== 'object') return;
  const { sessionId, runId, executionId } = value as Partial<AgentStreamDiagnostic>;
  if (typeof sessionId === 'string' && typeof runId === 'string' && typeof executionId === 'string') {
    return { sessionId, runId, executionId };
  }
}
