import { useState } from 'react';
import { NotesView as ProductNotes } from '../../src/renderer/components/NotesView';
import type { NoteRevisionTarget, NotesData } from '../../src/renderer/components/notes-data';
import { NOTE_REVISION_CONFLICT, type MarkdownNote } from '../../src/shared/markdown-note';

export type NotesFixture = {
  notes: MarkdownNote[];
  trash: MarkdownNote[];
  writes: NoteRevisionTarget[];
  moves: NoteRevisionTarget[][];
  error?: 'failure' | 'conflict' | 'removed';
  cancel?: boolean;
  copied?: string;
};

declare global {
  interface Window { notesFixture?: NotesFixture }
}

export function NotesView() {
  const fixture = window.notesFixture;
  return fixture ? <FixturePanel fixture={fixture} /> : <ProductNotes />;
}

function FixturePanel({ fixture }: { fixture: NotesFixture }) {
  const [data] = useState(() => {
    const images = new Map<string, ArrayBuffer>();
    const move = (targets: NoteRevisionTarget[]) => {
      const records = targets.map(({ id, expectedRevision }) =>
        fixture.notes.find(note => note.id === id && note.revision === expectedRevision));
      if (records.some(note => !note)) throw new Error('A selected note changed.');
      fixture.moves.push(targets);
      fixture.trash.push(...records.filter(note => note !== undefined));
      fixture.notes = fixture.notes.filter(note => !targets.some(target => target.id === note.id));
    };
    const data: NotesData = {
      list: async () => fixture.notes.map(({ body, ...summary }) => ({
        ...summary, excerpt: body.split('\n').find(Boolean)?.slice(0, 90),
      })),
      get: async (_projectId, id) => structuredClone(fixture.notes.find(note => note.id === id) ?? null),
      create: async () => { throw new Error('Create is outside this fixture.'); },
      update: async (_projectId, id, { expectedRevision, ...draft }) => {
        fixture.writes.push({ id, expectedRevision: expectedRevision ?? -1 });
        const note = fixture.notes.find(note => note.id === id);
        if (!note) return null;
        if (fixture.error === 'failure') throw new Error('Fixture write failed');
        if (fixture.error === 'removed') {
          fixture.notes = fixture.notes.filter(row => row.id !== id);
          fixture.trash.push(note);
          return null;
        }
        if (fixture.error === 'conflict' || expectedRevision !== note.revision) {
          return { ok: false, code: NOTE_REVISION_CONFLICT, currentRevision: note.revision + 1 };
        }
        Object.assign(note, structuredClone(draft), { revision: note.revision + 1 });
        return { ok: true, note: structuredClone(note) };
      },
      remove: async (_projectId, id, expectedRevision) => {
        if (fixture.cancel) return false;
        move([{ id, expectedRevision: expectedRevision ?? -1 }]);
        return true;
      },
      moveBatchToTrash: async (_projectId, targets) => move(targets),
      readImage: async (_projectId, _id, filename) => images.get(filename) ?? null,
      saveImage: async (_projectId, _id, bytes) => {
        await new Promise(resolve => setTimeout(resolve, 100));
        images.set('fixture.png', bytes);
        return 'fixture.png';
      },
    };
    return data;
  });
  return <ProductNotes data={data}
    TrashView={({ onClose, onChanged }) => <section aria-label="Trashed notes">
      <button onClick={onClose}>Back</button>
      <h2>Trash</h2>
      {fixture.trash.map(note => <button key={note.id} onClick={() => {
        fixture.trash = fixture.trash.filter(row => row.id !== note.id);
        fixture.notes.push(note);
        onChanged();
        onClose();
      }}>Restore {note.title}</button>)}
    </section>}
    ImportDialog={({ mode, onClose }) => <button onClick={onClose}>Fixture import {mode}</button>}
  />;
}
