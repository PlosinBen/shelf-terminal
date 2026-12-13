export const ATTENTION_IPC = {
  report: 'attention:report',
  update: 'attention:update',
  refresh: 'attention:refresh',
  jump: 'attention:jump',
  confirmJump: 'attention:confirm-jump',
  navigate: 'attention:navigate',
  workers: 'attention:workers',
} as const;

type TabDestination = { tabId: string };
type ParentDestination = { parent: { projectId: string; agentViewId: string }; delegationId: string };
type BlockerSummary = { key: string; projectId: string; title: string; detail: string };
export type AttentionBlocker = BlockerSummary & (
  | { kind: 'permission' | 'picker' | 'reconnect'; destination: TabDestination }
  | { kind: 'authorization'; destination: { requestId: string; tabId?: string }; expiresAt: number }
  | { kind: 'worker'; destination: TabDestination | ParentDestination }
);
export type AttentionHandoff = { projectId: string; token: number };
export type AttentionItem = AttentionBlocker & { occurrence: number };
export type AttentionWorker = { id: string; projectId: string; agentViewId: string; title: string; detail: string };

const priority = { authorization: 0, permission: 0, picker: 0, worker: 1, reconnect: 2 };
export function createAttentionOrder() {
  let nextOccurrence = 0;
  let active = new Map<string, number>();
  return (blockers: readonly AttentionBlocker[]): AttentionItem[] => {
    const items = blockers.map(item => ({
      ...item, occurrence: active.get(item.key) ?? ++nextOccurrence,
    }));
    active = new Map(items.map(item => [item.key, item.occurrence]));
    return items.sort((a, b) => priority[a.kind] - priority[b.kind] || a.occurrence - b.occurrence);
  };
}
