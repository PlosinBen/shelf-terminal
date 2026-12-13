import { AUTHORIZATION_TIMEOUT_MS } from '@shared/authorization';
import { AUTOPILOT } from '@shared/autopilot';
import { DELEGATION as D, sameAgentView, type AgentViewRef, type DelegationPicker, type DelegationView } from '@shared/agent-delegation';
import type { DelegationService } from './delegation';
import type { AppToolContext } from './app-tool';

/** Configured by the Agent manager. No circular import back into its session map. */
let runtime: {
  service: DelegationService;
  autopilot?: import('./autopilot').AutopilotRuntime;
  caller(ctx: AppToolContext): DelegationView;
  picker(request: DelegationPicker | { requestId: string }): boolean;
} | null = null;
const pending = new Map<string, { caller: DelegationView; candidates: AgentViewRef[]; resolve: (value: Selection) => void; timer: ReturnType<typeof setTimeout> }>();
type Selection = { cancelled: boolean; target?: AgentViewRef & { displayName: string; projectName: string }; error?: string };
export function configureDelegationRuntime(value: NonNullable<typeof runtime>): void { runtime = value; }
export function requireDelegationRuntime() {
  if (!runtime) throw new Error('Delegation service is not initialized');
  return runtime;
}
export async function selectDelegationTarget(ctx: AppToolContext, target?: AgentViewRef, taskId?: string) {
  const r = requireDelegationRuntime(); const caller = r.caller(ctx);
  if ([...pending.values()].some(p => p.caller.tabId === caller.tabId)) throw new Error('A target selection is already pending');
  if (!r.autopilot) throw new Error('Autopilot is unavailable');
  const allowed = r.autopilot.candidates(caller, taskId);
  r.service.clearSelection(caller);
  const candidates = r.service.candidates(caller).flatMap(candidate => {
    const policy = allowed.find(view => sameAgentView(view, candidate.view));
    if (!policy || (target && !sameAgentView(target, candidate.view))) return [];
    return [{ ...candidate, unavailableReason: policy.unavailableReason ?? candidate.unavailableReason }];
  });
  if (target) {
    const candidate = candidates[0];
    if (!candidate) throw new Error('Worker is outside this project');
    if (candidate.unavailableReason) throw new Error(candidate.unavailableReason);
  } else {
    if (!candidates.length) throw new Error('No worktree Agent candidates in this project');
    if (candidates.every(candidate => candidate.unavailableReason)) {
      const reasons = [...new Set(candidates.map(candidate => candidate.unavailableReason))];
      throw new Error('No available worktree Agents: ' + reasons.join(', '));
    }
  }
  const requestId = crypto.randomUUID();
  const expiresAt = Date.now() + AUTHORIZATION_TIMEOUT_MS;
  return new Promise<Selection>(resolve => {
    const timer = setTimeout(() => resolveDelegationTarget(requestId, null), AUTHORIZATION_TIMEOUT_MS); timer.unref?.();
    pending.set(requestId, { caller, candidates: candidates.map(c => c.view), resolve, timer });
    if (!r.picker({ requestId, caller, candidates, expiresAt })) resolveDelegationTarget(requestId, null);
  });
}
export function resolveDelegationTarget(requestId: string, target: AgentViewRef | null) {
  const p = pending.get(requestId);
  if (!p) throw new Error(`Target selection is no longer pending: ${requestId}`);
  pending.delete(requestId); clearTimeout(p.timer);
  const r = requireDelegationRuntime(); r.picker({ requestId });
  if (!target) { p.resolve({ cancelled: true }); return; }
  try {
    const current = r.autopilot?.candidates(p.caller).find(candidate => sameAgentView(candidate, target));
    if (!p.candidates.some(candidate => sameAgentView(candidate, target)) || !current) throw new Error('Worker is outside this selection');
    if (current.unavailableReason) throw new Error(current.unavailableReason);
    const selected = r.service.select(p.caller, target);
    p.resolve({ cancelled: false, target: { projectId: selected.projectId, agentViewId: selected.agentViewId,
      displayName: selected.displayName, projectName: selected.projectName } });
  }
  catch (error) { p.resolve({ cancelled: true, error: String(error) }); }
}
export function cancelDelegationPickers(tabIds: string[]) {
  for (const [id, request] of pending) if (tabIds.includes(request.caller.tabId)) resolveDelegationTarget(id, null);
}
export function isTaskOperation(op: string): boolean { return Object.values(AUTOPILOT.OP).some(value => value === op); }
export function isDelegationOperation(op: string): boolean {
  return Object.values(D.OP).some(value => value === op) || isTaskOperation(op);
}
