import { createAttentionOrder, type AttentionBlocker, type AttentionHandoff, type AttentionItem } from '@shared/attention';

export function createAttentionRegistry<Owner>() {
  const projects = new Map<string, { owner: Owner; items: AttentionBlocker[] }>();
  const transferring = new Map<string, { token: number; target?: Owner }>();
  const order = createAttentionOrder();
  let token = 0;
  let items: AttentionItem[] = [];
  let system: readonly AttentionBlocker[] = [];

  function reconcile() {
    const distinct = new Map<string, AttentionBlocker>();
    for (const { items } of projects.values()) {
      for (const item of items) {
        if (!distinct.has(item.key) || 'tabId' in item.destination) distinct.set(item.key, item);
      }
    }
    items = order([...distinct.values(), ...system]);
  }

  return {
    items: () => items,
    setSystem(blockers: readonly AttentionBlocker[]) { system = blockers; reconcile(); },
    isTransferring: (projectId: string) => transferring.has(projectId),
    begin(projectId: string) { transferring.set(projectId, { token: ++token }); },
    finish(projectId: string, target: Owner): AttentionHandoff | undefined {
      const transfer = transferring.get(projectId);
      if (!transfer) return;
      transfer.target = target;
      return { projectId, token: transfer.token };
    },
    expire(handoff: AttentionHandoff) {
      if (transferring.get(handoff.projectId)?.token !== handoff.token) return;
      transferring.delete(handoff.projectId);
      projects.delete(handoff.projectId);
      reconcile();
    },
    report(owner: Owner, blockers: AttentionBlocker[], handoff?: AttentionHandoff) {
      const next = new Map<string, AttentionBlocker[]>();
      if (handoff) {
        const transfer = transferring.get(handoff.projectId);
        if (transfer?.token !== handoff.token || transfer.target !== owner) return false;
        transferring.delete(handoff.projectId);
        projects.delete(handoff.projectId);
      }
      for (const item of blockers) {
        if (transferring.has(item.projectId)) continue;
        const group = next.get(item.projectId) ?? [];
        group.push(item);
        next.set(item.projectId, group);
      }
      for (const [projectId, previous] of projects) {
        if (previous.owner === owner && !transferring.has(projectId)) projects.delete(projectId);
      }
      for (const [projectId, items] of next) projects.set(projectId, { owner, items });
      reconcile();
      return true;
    },
    remove(owner: Owner) {
      for (const [projectId, value] of projects) {
        if (value.owner === owner) projects.delete(projectId);
      }
      reconcile();
    },
    destination(occurrence: number, accepts: (owner: Owner, item: AttentionItem) => boolean) {
      const item = items.find(item => item.occurrence === occurrence);
      if (!item || transferring.has(item.projectId)) return;
      const owner = projects.get(item.projectId)?.owner;
      if (owner === undefined || !accepts(owner, item)) return;
      return { owner, item };
    },
  };
}
