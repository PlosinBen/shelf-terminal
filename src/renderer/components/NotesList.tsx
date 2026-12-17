import { useLayoutEffect, useRef } from 'react';
import { PanelButton, PanelEmptyState, PanelFilterBar, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import type { Filter } from './notes-types';

export interface NotesRow {
  id: string;
  title: string;
  origin: keyof typeof sources;
  category: string;
  updatedAt: string;
  author: string;
  isDone?: boolean;
  excerpt?: string;
}

const sources = {
  [RECORD_ORIGIN.USER]: 'User note',
  [RECORD_ORIGIN.AGENT]: 'Agent record',
};

const statuses: Filter[] = ['active', 'done', 'all'];

function categoryLabel(category: string) {
  if (category === 'note' || !category) return 'General';
  return category.charAt(0).toUpperCase() + category.slice(1);
}

export function NoteDetails({ note }: { note: Omit<NotesRow, 'author'> & { author?: string } }) {
  const updated = new Date(note.updatedAt);
  return (
    <>
      <span className="notes-badges">
        <StatusBadge>{sources[note.origin]}</StatusBadge>
        <StatusBadge>{categoryLabel(note.category)}</StatusBadge>
        {note.isDone && <StatusBadge tone="success">Done</StatusBadge>}
      </span>
      <span className="notes-list-time">
        {note.author ?? sources[note.origin]}
        {Number.isFinite(updated.getTime()) && <> · Updated <time dateTime={note.updatedAt}>{updated.toLocaleDateString()}</time></>}
      </span>
    </>
  );
}

export function NotesRows({ notes, onPick, restoreFocus }: {
  notes: NotesRow[];
  onPick: (id: string) => void;
  restoreFocus?: string;
}) {
  const restoredButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    restoredButton.current?.focus();
  }, [restoreFocus]);
  return (
    <PanelList className="notes-list">
      {notes.map(note => (
        <li key={note.id}>
          <PanelListRow
            className="notes-list-item"
            title={<span className="notes-list-title">{note.title || 'Untitled note'}</span>}
            subtitle={<>
              {note.excerpt && <span className="notes-excerpt">{note.excerpt}</span>}
              <NoteDetails note={note} />
            </>}
            button={{
              onClick: () => onPick(note.id),
              ref: note.id === restoreFocus ? restoredButton : undefined,
            }}
          />
        </li>
      ))}
    </PanelList>
  );
}

export function NotesList({
  notes, filter, onFilterChange, source, onSourceChange, category, onCategoryChange, onPick, restoreFocus,
}: {
  notes: NotesRow[];
  filter: Filter;
  onFilterChange: (filter: Filter) => void;
  source: string;
  onSourceChange: (source: string) => void;
  category: string;
  onCategoryChange: (category: string) => void;
  onPick: (id: string) => void;
  restoreFocus?: string;
}) {
  const categories = Array.from(new Set(notes.map(note => note.category))).sort();
  const visible = notes.filter(note =>
    (filter === 'all' || Boolean(note.isDone) === (filter === 'done')) &&
    (!source || note.origin === source) &&
    (!category || note.category === category),
  );
  return (
    <>
      <PanelFilterBar className="notes-filters">
        <div className="notes-status-filters" role="group" aria-label="Status">
          {statuses.map(status => (
            <PanelButton key={status} className={`notes-filter-tab ${filter === status ? 'active' : ''}`} aria-pressed={filter === status} onClick={() => onFilterChange(status)}>
              {status.charAt(0).toUpperCase() + status.slice(1)}
            </PanelButton>
          ))}
        </div>
        <select aria-label="Source" value={source} onChange={event => onSourceChange(event.target.value)}>
          <option value="">Source: all</option>
          {Object.entries(sources).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select aria-label="Type" value={category} onChange={event => onCategoryChange(event.target.value)}>
          <option value="">Type: all</option>
          {category && !categories.includes(category) && <option value={category}>{categoryLabel(category)}</option>}
          {categories.map(value => <option key={value} value={value}>{categoryLabel(value)}</option>)}
        </select>
      </PanelFilterBar>
      <div className="notes-body">
        {visible.length
          ? <NotesRows notes={visible} onPick={onPick} restoreFocus={restoreFocus} />
          : <PanelEmptyState className="notes-empty">{notes.length ? 'No notes match these filters.' : 'No notes yet'}</PanelEmptyState>}
      </div>
    </>
  );
}
