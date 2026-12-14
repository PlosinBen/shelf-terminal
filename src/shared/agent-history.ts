import type { AgentDiff } from './agent-diff';
import type { AgentInputMessage } from './agent-input';
import type { AgentFile, FoldBase } from './types';

/**
 * Renderer-side message variant. Mirrors `AgentMessage` from `@shared/types`
 * (canonical provider-emitted shape) PLUS a `'user'` variant for messages the
 * user types into the input — providers never emit `user` (renderer-only).
 *
 * Discriminated union: each `type` carries exactly the fields it needs.
 * Common metadata (id / timestamp / provider) is intersected on top.
 *
 * Naming is pure rendering vocabulary — no provider semantics:
 *   reply / note / system / error / fold_* / user.
 *
 * See agent-ui#5 for design rationale.
 */
export type AgentMsg = {
  id: string;
  provider?: string;
  timestamp: number;
  /** Persistence-only snapshot marker; never signals runtime execution end. */
  exitInterrupted?: true;
  /**
   * Set when this message was emitted BY A SUBAGENT — value is the outer Agent
   * tool_use's id. The timeline nests it under that card instead of the main list.
   * Only reply + fold_* carry it. See subagent-display.
   */
  parentToolUseId?: string;
} & (
  | { type: 'reply'; content: string; streaming?: boolean }
  | { type: 'note'; content: string }
  | { type: 'system'; content: string }
  | { type: 'error'; content: string }
  | (FoldBase & { type: 'fold_text';     body?: { content: string; tone?: 'muted' }; streaming?: boolean })
  | (FoldBase & { type: 'fold_code'; details?: string; body?: { content: string } })
  | (FoldBase & { type: 'fold_markdown'; body?: { content: string } })
  | (FoldBase & { type: 'fold_diff';     body?: { diff: AgentDiff } })
  | { type: 'user'; content: string; images?: string[]; files?: AgentFile[]; inputMessage?: AgentInputMessage }
);

export const AGENT_HISTORY_IMPORT_BATCH_SIZE = 100;
export const LEGACY_AGENT_HISTORY_DB = 'shelf-agent-history';

export interface LegacyAgentHistoryRow {
  sessionId: string;
  message: AgentMsg;
}

export interface AgentHistoryApi {
  loadLatest(sessionId: string, limit: number): Promise<AgentMsg[]>;
  saveDelta(sessionId: string, messages: AgentMsg[], deletedIds: string[]): Promise<void>;
  clearSession(sessionId: string): Promise<void>;
  getMigrationStatus(): Promise<boolean>;
  importLegacyBatch(rows: LegacyAgentHistoryRow[]): Promise<void>;
  completeMigration(): Promise<void>;
}
