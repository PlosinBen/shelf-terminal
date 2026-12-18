import { assignedLabel } from './note-assignments';
import type { NoteAssignmentView } from '@shared/note-assignment';
import { Fragment, useId, useLayoutEffect, useRef } from 'react';
import { PanelActionBar, PanelButton, PanelEmptyState, PanelFilterBar, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import type { NoteTrashTarget } from '@shared/notes-trash';
import type { Filter } from './notes-types';
import { CheckIcon, CloseIcon, FilterIcon } from './icons';
import { dismissOnEscape, moveMenuFocus } from '../utils/renderer-overlay';

export interface NotesRow {
  id: string;
  title: string;
  origin: keyof typeof sources;
  category: string;
  updatedAt: string;
  author?: string;
  sourceProject?: string;
  revision?: number;
  isDone?: boolean;
  excerpt?: string;
  assignment?: NoteAssignmentView;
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

export function NoteDetails({ note }: { note: NotesRow }) {
  const updated = new Date(note.updatedAt);
  return (
    <>
      <span className="notes-badges">
        <StatusBadge>{sources[note.origin]}</StatusBadge>
        <StatusBadge>{categoryLabel(note.category)}</StatusBadge>
        {note.assignment ? <StatusBadge className="notes-assigned-badge">{assignedLabel(note.assignment)}</StatusBadge>
          : note.isDone && <StatusBadge tone="success">Done</StatusBadge>}
      </span>
      <span className="notes-list-time">
        {note.author ?? (note.origin === RECORD_ORIGIN.AGENT ? 'Agent' : 'User')}
        {note.sourceProject && <> · From {note.sourceProject}</>}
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

function projectRowStatus(note: NotesRow) {
  if (note.assignment?.roundActive) return { mark: 'running', label: 'Assigned, round in progress' };
  if (note.assignment?.workId) return { mark: 'review', label: 'Assigned, round ended, pending review' };
  if (note.assignment) return { mark: 'unknown', label: 'Assigned, round status unavailable' };
  return note.isDone ? { mark: 'done', label: 'Done' } : { mark: 'active', label: 'Active' };
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const olderDayFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function ProjectNoteRows({ notes, onPick, restoreFocus }: {
  notes: NotesRow[];
  onPick: (id: string) => void;
  restoreFocus?: string;
}) {
  const restoredButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    restoredButton.current?.focus();
  }, [restoreFocus]);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  let previousDay: string | undefined;
  return (
    <PanelList className="notes-project-list">
      {notes.map(note => {
        const updated = new Date(note.updatedAt);
        const validDate = Number.isFinite(updated.getTime());
        const day = updated.toDateString();
        const showDay = day !== previousDay;
        previousDay = day;
        const dayLabel = !validDate ? 'Unknown date' : day === today.toDateString() ? 'Today'
          : day === yesterday.toDateString() ? 'Yesterday'
            : (updated.getFullYear() === today.getFullYear() ? dayFormat : olderDayFormat).format(updated);
        const title = note.title || 'Untitled note';
        const status = projectRowStatus(note);
        const worker = note.assignment?.worker.label;
        const time = validDate ? timeFormat.format(updated) : '';
        const description = [status.label, worker, validDate ? `Updated ${olderDayFormat.format(updated)} · ${time}` : 'Update time unavailable'].filter(Boolean);
        return (
          <Fragment key={note.id}>
            {showDay && <li className="notes-date-group" role="presentation"><h3>{dayLabel}</h3></li>}
            <li className="notes-project-entry">
              <PanelListRow
                className="notes-project-row"
                title={<>
                  <span className="notes-row-mark" data-status={status.mark} aria-hidden="true">
                    {status.mark === 'done' && <CheckIcon size={15} />}
                  </span>
                  <span className="notes-list-title">{title}</span>
                </>}
                meta={note.assignment ? <span className="notes-row-worker" aria-hidden="true">{worker}</span>
                  : validDate && <time aria-hidden="true" dateTime={note.updatedAt}>{time}</time>}
                button={{
                  'aria-label': title,
                  'aria-description': description.join(', '),
                  title: [title, ...description].join('\n'),
                  onClick: () => onPick(note.id),
                  ref: note.id === restoreFocus ? restoredButton : undefined,
                }}
              />
              <span className="notes-row-focus-tooltip" role="tooltip" aria-hidden="true">
                {[title, ...description].join('\n')}
              </span>
            </li>
          </Fragment>
        );
      })}
    </PanelList>
  );
}

export function NotesList({
  notes, filter, onFilterChange, source, onSourceChange, category, onCategoryChange, onPick, restoreFocus, onRemoveBatch, movingBatch,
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
  onRemoveBatch?: (targets: NoteTrashTarget[]) => void;
  movingBatch?: boolean;
}) {
  const categories = new Set(notes.map(note => note.category));
  if (category) categories.add(category);
  const filterId = useId();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterPopover = useRef<HTMLDivElement>(null);
  const applied = Number(!!source) + Number(!!category);
  const filters = [
    { label: 'Source', value: source, change: onSourceChange, options: Object.entries(sources) },
    { label: 'Type', value: category, change: onCategoryChange, options: [...categories].sort().map(value => [value, categoryLabel(value)]) },
  ];
  const closeFilter = () => {
    filterPopover.current?.hidePopover();
    filterTrigger.current?.focus();
  };
  const visible = notes.filter(note =>
    (filter === 'all' || (Boolean(note.isDone) && !note.assignment) === (filter === 'done')) &&
    (!source || note.origin === source) &&
    (!category || note.category === category),
  );
  const targets = filter === 'done' && onRemoveBatch
    ? visible.flatMap(note => !note.assignment && note.revision && note.revision > 0
      ? [{ id: note.id, expectedRevision: note.revision }] : [])
    : [];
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
        <PanelButton ref={filterTrigger} className="notes-filter-trigger" variant="icon"
          aria-label="Filter by source or type" aria-description={applied ? `${applied} applied` : undefined}
          title="Filter by source or type" popoverTarget={filterId} data-applied={applied > 0}>
          <FilterIcon size={15} />{applied > 0 && applied}
        </PanelButton>
        <div ref={filterPopover} id={filterId} popover="auto" role="dialog" aria-label="Note filters"
          className="notes-filter-popover" onKeyDown={event => {
            dismissOnEscape(event, closeFilter);
            moveMenuFocus(event);
          }}>
          {filters.map(({ label, value, change, options }) => (
            <div key={label} className="notes-filter-options" role="group" aria-label={label}>
              <span>{label}</span>
              {[['', 'All'], ...options].map(([key, name]) => (
                <PanelButton key={key} aria-pressed={key === value} onClick={() => {
                  change(key);
                  closeFilter();
                }}>{name}</PanelButton>
              ))}
            </div>
          ))}
        </div>
      </PanelFilterBar>
      {applied > 0 && <div className="notes-applied-filters">
        {filters.map(({ label, value, change, options }) => value && (
          <PanelButton key={label} aria-label={`Clear ${label.toLowerCase()} filter`} onClick={() => {
            change('');
            filterTrigger.current?.focus();
          }}>
            <span>{options.find(([key]) => key === value)?.[1] ?? categoryLabel(value)}</span><CloseIcon size={12} />
          </PanelButton>
        ))}
      </div>}
      {targets.length > 0 && <PanelActionBar className="notes-bulk-row">
        <PanelButton variant="danger" disabled={movingBatch} onClick={() => onRemoveBatch?.(targets)}>
          Move {targets.length} {targets.length === 1 ? 'note' : 'notes'} to Trash
        </PanelButton>
      </PanelActionBar>}
      <div className="notes-body">
        {visible.length
          ? <ProjectNoteRows notes={visible} onPick={onPick} restoreFocus={restoreFocus} />
          : <PanelEmptyState className="notes-empty">{notes.length ? 'No notes match these filters.' : 'No notes yet'}</PanelEmptyState>}
      </div>
    </>
  );
}
