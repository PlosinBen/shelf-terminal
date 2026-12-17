import { PanelActionBar, PanelButton, PanelEmptyState, PanelFilterBar, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import type { NoteMeta, Filter } from './notes-types';

export function NotesList({
  notes, counts, bulkDoneCount, filter, onFilterChange, onPick, onDeleteAllDone,
}: {
  notes: NoteMeta[];
  counts: { active: number; done: number; all: number };
  bulkDoneCount: number;
  filter: Filter;
  onFilterChange: (f: Filter) => void;
  onPick: (id: string) => void;
  onDeleteAllDone: () => void;
}) {
  // Bulk-action row only surfaces when there's actually something to act on
  // — keeps the toolbar clean for Active / All filters.
  const showBulkRow = filter === 'done' && bulkDoneCount > 0;
  return (
    <>
      <PanelFilterBar>
        <FilterTab label="Active" count={counts.active} active={filter === 'active'} onClick={() => onFilterChange('active')} />
        <FilterTab label="Done" count={counts.done} active={filter === 'done'} onClick={() => onFilterChange('done')} />
        <FilterTab label="All" count={counts.all} active={filter === 'all'} onClick={() => onFilterChange('all')} />
      </PanelFilterBar>
      {showBulkRow && (
        <PanelActionBar className="notes-bulk-row">
          <PanelButton variant="danger" className="notes-bulk-delete" onClick={onDeleteAllDone}>
            Move {bulkDoneCount} Done {bulkDoneCount === 1 ? 'note' : 'notes'} to Trash
          </PanelButton>
        </PanelActionBar>
      )}
      <div className="notes-body">
        {notes.length === 0 ? (
          <PanelEmptyState className="notes-empty">{counts.all === 0 ? 'No notes yet' : 'No notes match this filter'}</PanelEmptyState>
        ) : (
          <PanelList className="notes-list">
            {notes.map((n) => (
              <li key={n.id}>
                <PanelListRow
                  className={`notes-list-item ${n.isDone ? 'notes-list-item-done' : ''}`}
                  title={<span className="notes-list-title">{n.title || '(untitled)'}</span>}
                  meta={<span className="notes-list-time">{relativeTime(n.updated)}</span>}
                  button={{ onClick: () => onPick(n.id) }}
                />
              </li>
            ))}
          </PanelList>
        )}
      </div>
    </>
  );
}

function FilterTab({
  label, count, active, onClick,
}: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <PanelButton
      className={`notes-filter-tab ${active ? 'active' : ''}`}
      aria-pressed={active}
      onClick={onClick}
    >
      {label} <StatusBadge className="notes-filter-count">{count}</StatusBadge>
    </PanelButton>
  );
}

function relativeTime(iso: string): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60_000) return 'just now';
  if (diff < 3600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.round(diff / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}
