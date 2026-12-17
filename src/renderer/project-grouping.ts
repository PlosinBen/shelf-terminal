/**
 * Sidebar project grouping.
 *
 * A project and its worktree children form ONE visual group that moves as a unit
 * when reordered. The store keeps `projects[]` FLAT (so `activeProjectIndex` and
 * index-based keybindings stay untouched) but upholds one invariant: a worktree
 * child sits immediately after its parent. These pure helpers own that invariant
 * and the group-granular reorder math, kept out of the store so they're testable.
 *
 * Generic over any item exposing the canonical project identity fields.
 */

export interface GroupableItem {
  readonly id: string;
  readonly parentProjectId: string | null;
}

/**
 * Partition a flat item list into contiguous groups. Assumes the group invariant
 * holds (children already follow their parent — call `groupedOrder` first if not).
 * A group is a run starting at a parent (or an orphan child whose parent is absent)
 * followed by that parent's children. Returns arrays of indices into `items`.
 */
export function computeGroups<T extends GroupableItem>(items: readonly T[]): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < items.length; i++) {
    const pid = items[i].parentProjectId;
    const last = groups[groups.length - 1];
    if (pid && last && items[last[0]].id === pid) {
      last.push(i);
    } else {
      groups.push([i]);
    }
  }
  return groups;
}

export interface ConnectableGroupableItem extends GroupableItem {
  readonly tabs: readonly unknown[];
  readonly pinned?: boolean;
}

/**
 * Return indices into the original flat project list that should be visible.
 * Connected-only mode keeps an entire visual group when any member has a tab.
 */
export function computeVisibleProjectIndices<T extends ConnectableGroupableItem>(
  items: readonly T[],
  hideDisconnected: boolean,
): number[] {
  const byPin = (a: number, b: number) => Number(items[b].pinned === true) - Number(items[a].pinned === true);
  return computeGroups(items)
    .filter(group => !hideDisconnected || group.some(index => items[index].tabs.length > 0))
    .sort(([a], [b]) => Number(!items[b].parentProjectId && items[b].pinned === true)
      - Number(!items[a].parentProjectId && items[a].pinned === true))
    .flatMap(([head, ...children]) => [head, ...children.sort(byPin)]);
}

/** Navigate in display order, even when the current project is filtered out. */
export function findDirectionalVisibleProjectIndex(
  orderedIndices: readonly number[],
  visibleIndices: readonly number[],
  activeProjectIndex: number,
  direction: -1 | 1,
): number | null {
  const current = orderedIndices.indexOf(activeProjectIndex);
  for (let i = current + direction; i >= 0 && i < orderedIndices.length; i += direction) {
    if (visibleIndices.includes(orderedIndices[i])) return orderedIndices[i];
  }
  return null;
}

/**
 * Normalize order so every worktree child sits directly after its parent, in a
 * stable way: parents keep their relative order, a parent's children keep theirs,
 * and an orphan child (parent not present) stays where it is as its own row. Used
 * on load (persisted order may predate grouping) and after appending a new child.
 */
export function groupedOrder<T extends GroupableItem>(items: T[]): T[] {
  const ids = new Set(items.map((it) => it.id));
  const result: T[] = [];
  const used = new Array<boolean>(items.length).fill(false);

  for (let i = 0; i < items.length; i++) {
    if (used[i]) continue;
    const it = items[i];
    const pid = it.parentProjectId;
    // A child whose parent exists is emitted alongside that parent below — skip
    // here so it lands right after the parent, not at its original position.
    if (pid && ids.has(pid)) continue;

    // Parent (or orphan child): emit it, then pull in its children in order.
    result.push(it);
    used[i] = true;
    if (pid) continue; // orphan child has no children of its own
    for (let j = 0; j < items.length; j++) {
      if (used[j]) continue;
      if (items[j].parentProjectId === it.id) {
        result.push(items[j]);
        used[j] = true;
      }
    }
  }
  return result;
}

/**
 * Move the whole group containing `fromIndex` to the slot of the group containing
 * `toIndex`, preserving each group's internal order. Group-granular analogue of a
 * flat splice: dragging any row drags its entire group. Returns the same reference
 * when the move is a no-op (same group) so callers can skip re-render.
 */
export function moveGroup<T extends GroupableItem>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || fromIndex >= items.length) return items;
  if (toIndex < 0 || toIndex >= items.length) return items;

  const groups = computeGroups(items);
  const fromG = groups.findIndex((g) => g.includes(fromIndex));
  const toG = groups.findIndex((g) => g.includes(toIndex));
  if (fromG === -1 || toG === -1 || fromG === toG) return items;

  const order = groups.slice();
  const [moved] = order.splice(fromG, 1);
  order.splice(toG, 0, moved);
  return order.flatMap((g) => g.map((idx) => items[idx]));
}
