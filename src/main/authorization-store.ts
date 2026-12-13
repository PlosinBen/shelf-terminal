import type { AuthorizationDecision, AuthorizationPane, AuthorizationRequest } from '@shared/authorization';

export function isForegroundAuthorization(
  request: Pick<AuthorizationRequest, 'projectId' | 'tabId'>,
  pane: AuthorizationPane | undefined,
  focused: boolean,
) {
  return focused && !!request.tabId && pane?.projectId === request.projectId && pane.tabIds.includes(request.tabId);
}

export function createAuthorizationStore<Owner>(changed: () => void, now = Date.now) {
  const entries = new Map<string, {
    request: AuthorizationRequest;
    owner?: Owner;
    queued: boolean;
    settle: (decision: AuthorizationDecision) => void;
    active: () => boolean;
    timer: ReturnType<typeof setTimeout>;
  }>();

  function finish(id: string, decision: AuthorizationDecision) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimeout(entry.timer);
    entry.settle(decision);
    changed();
  }

  function valid(id: string) {
    const entry = entries.get(id);
    if (!entry) return;
    if (entry.request.expiresAt <= now() || !entry.active()) {
      finish(id, null);
      return;
    }
    return entry;
  }

  return {
    add(request: AuthorizationRequest, owner: Owner | undefined,
      settle: (decision: AuthorizationDecision) => void, active: () => boolean) {
      if (entries.has(request.requestId)) return false;
      const timer = setTimeout(() => finish(request.requestId, null), Math.max(0, request.expiresAt - now()));
      timer.unref?.();
      entries.set(request.requestId, { request, owner, queued: owner === undefined, settle, active, timer });
      changed();
      return true;
    },
    request: (id: string) => valid(id)?.request,
    background: () => [...entries.values()].filter(entry => entry.queued).map(entry => entry.request),
    presented(owner: Owner) {
      return [...entries.keys()].flatMap(id => {
        const entry = valid(id);
        return entry?.owner === owner ? [entry.request] : [];
      });
    },
    reveal(id: string, owner: Owner) {
      const entry = valid(id);
      if (!entry) return false;
      entry.owner = owner;
      changed();
      return true;
    },
    decide(id: string, owner: Owner, kind: AuthorizationRequest['kind'], decision: AuthorizationDecision) {
      const entry = valid(id);
      if (entry?.owner !== owner || entry?.request.kind !== kind) return false;
      finish(id, decision);
      return true;
    },
    defer(owner: Owner, projectId?: string) {
      let dirty = false;
      for (const entry of entries.values()) {
        if (entry.owner !== owner || (projectId && entry.request.projectId !== projectId)) continue;
        entry.owner = undefined;
        entry.queued = true;
        dirty = true;
      }
      if (dirty) changed();
    },
    cancelTab(tabId: string) {
      for (const [id, entry] of entries) {
        if (entry.request.tabId === tabId) finish(id, null);
      }
    },
    withdraw(id: string) {
      const entry = entries.get(id);
      if (!entry) return;
      entries.delete(id);
      clearTimeout(entry.timer);
      changed();
    },
  };
}
