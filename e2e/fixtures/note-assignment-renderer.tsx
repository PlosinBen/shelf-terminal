import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { WorktreeDialog } from '../../src/renderer/components/WorktreeDialog';
import { RightPanel } from '../../src/renderer/components/RightPanel';
import { NotesView } from '../../src/renderer/components/NotesView';
import { AutopilotPanel } from '../../src/renderer/components/agent/AutopilotPanel';
import type { NoteAssignment, WorkNoteRound, WorkNoteSelection } from '../../src/renderer/components/note-assignments';
import { emit, Events, onAddProject } from '../../src/renderer/events';
import { setProjects } from '../../src/renderer/store';
import { setAutopilotSnapshot, setDelegations } from '../../src/renderer/delegationStore';
import { buildThemeVars, getTheme } from '../../src/renderer/themes';
import { AUTOPILOT, developmentGrants } from '../../src/shared/autopilot';
import { unavailableWorktreePrefs } from '../../src/shared/worktree-agent-prefs';
import type { DelegationView, WorktreeHandoff } from '../../src/shared/agent-delegation';
import type { Project } from '../../src/shared/projects';
import type { MarkdownNote, MarkdownNoteUpdate } from '../../src/shared/markdown-note';
import '../../src/renderer/styles/tokens.css';
import '../../src/renderer/styles/base.css';
import '../../src/renderer/styles/layout.css';
import '../../src/renderer/styles/settings.css';
import '../../src/renderer/styles/workspace-controls.css';
import '../../src/renderer/styles/agent.css';
import '../../src/renderer/styles/panel-content.css';
import '../../src/renderer/styles/panels.css';
import '../../src/renderer/styles/overlays.css';

const project: Project = {
  id: 'project', name: 'Notes Demo', cwd: '/fixture/project', connection: { type: 'local' }, maxTabs: 4,
  initScript: null, envPlain: {}, defaultTabs: [], quickCommands: [], featureNoteDir: '.agent/features',
  parentProjectId: null, worktreeBranch: null, baseBranch: null, agentViews: { parent: { provider: 'codex', prefs: {} } },
};
const parent = { projectId: project.id, agentViewId: 'parent' };
const owner = { parent, parentAvailable: true, displayName: 'Parent', grants: developmentGrants(), reportState: AUTOPILOT.REPORT_STATE.NORMAL };
const worker = { projectId: 'worker', agentViewId: 'view', label: 'Codex · Notes UI', delegationId: 'delegation' };
const mainView: DelegationView = { ...parent, projectName: project.name, displayName: 'Parent', tabId: 'parent-tab',
  cwd: project.cwd, provider: 'codex', worktree: false, available: true };

function note(id: string, title: string, body = title): MarkdownNote {
  return { id, title, body, revision: 1, rootProjectId: project.id, isDone: false, category: 'note', origin: 'user',
    source: { projectId: project.id }, images: [], createdAt: '2026-12-18', updatedAt: '2026-12-18' };
}

const notes = [
  note('work', 'Work Note picker and Assigned display', 'Show the work Note in the picker, Notes and Autopilot.'),
  note('second', 'Review the same worker’s next assignment'),
  note('long', 'ValidateNotesAssignmentAcrossRestartsAndReviewHandoffs'.repeat(2), 'Verify the review handoff.'),
  note('ref', 'Unified Notes rollout'),
];
let assignments: NoteAssignment[] = [
  { noteId: 'work', assignmentId: 'first-assignment', delegationId: worker.delegationId, worker },
  { noteId: 'second', assignmentId: 'second-assignment', delegationId: worker.delegationId, worker },
];
const rounds: WorkNoteRound[] = assignments.map(item => ({ ...item, workId: item.noteId + '-round',
  workNote: { id: item.noteId, revision: 1 }, referenceNotes: [{ id: 'ref', revision: 1 }] }));
const listeners = new Set<(id: string) => void>();
const receipts: unknown[] = [];
let confirmationRace: string | undefined;
const changed = () => listeners.forEach(listener => listener(project.id));
const getNote = (id: string) => notes.find(item => item.id === id);
const fixture = {
  receipts, changeRevision: (id: string) => { const row = getNote(id); if (row) ++row.revision; },
  raceNextConfirmation: (id: string) => { confirmationRace = id; },
  openWorktree: (selection: WorkNoteSelection = {}) => {
    emit(Events.CREATE_WORKTREE, project.id, { branch: 'notes-review', agent: 'codex', sourceAgentSessionId: 'parent', ...selection });
  },
};

Object.assign(window, { noteAssignmentFixture: fixture, shelfApi: {
  notes: {
    onChanged: (listener: (id: string) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    listRoot: async () => notes.map(({ body, ...row }) => ({ ...row, excerpt: body })),
    getRoot: async (_project: string, id: string) => structuredClone(getNote(id) ?? null),
    quickCreate: async (_project: string, body: string) => {
      const row = note('created-' + notes.length, body.slice(2), body);
      notes.push(row);
      changed();
      return row;
    },
    update: async (_project: string, id: string, patch: MarkdownNoteUpdate) => {
      const row = getNote(id);
      if (!row) return null;
      if (row.revision !== patch.expectedRevision) return { ok: false, currentRevision: row.revision };
      const { expectedRevision, ...fields } = patch;
      Object.assign(row, fields, { revision: expectedRevision + 1 });
      receipts.push({ operation: 'update', patch });
      changed();
      return { ok: true, note: structuredClone(row) };
    },
  },
  agentBoard: { list: async () => [] },
  dialog: { confirm: async (title: string, prompt: string) => {
    receipts.push({ operation: 'confirmation', title, prompt });
    const raced = confirmationRace && getNote(confirmationRace);
    if (raced) ++raced.revision;
    confirmationRace = undefined;
    return true;
  } },
  git: {
    branchList: async () => [{ name: 'main', current: true }],
    listFeatureNotes: async () => ({ ok: true, notes: [{ path: 'legacy.md', title: 'Legacy note' }] }),
    worktreeAdd: async () => ({ ok: true, path: '/fixture/worktree', baseBranch: 'main' }),
    migrateNote: async () => ({ ok: true }),
  },
  autopilot: {
    noteAssignments: async () => structuredClone(assignments),
    noteRounds: async () => structuredClone(rounds),
    changeNoteAssignment: async (_project: string, input: { id: string; revision: number; assignmentId: string; delegationId: string; action: string }) => {
      const row = getNote(input.id);
      const assignment = assignments.find(item => item.noteId === input.id && item.assignmentId === input.assignmentId && item.delegationId === input.delegationId);
      if (!row || !assignment || row.revision !== input.revision) throw new Error('Work Note or assignment changed.');
      if (input.action === 'accept') { row.isDone = true; ++row.revision; }
      assignments = assignments.filter(item => item !== assignment);
      receipts.push({ operation: 'change', input });
      changed();
      return { ok: true };
    },
  },
  worktree: {
    queryPrefs: async () => unavailableWorktreePrefs('Fixture provider preferences'),
    cancelPrefs: async () => {},
    snapshotPrefs: async () => 'snapshot',
    lifecycle: async (_project: string, active: boolean) => { if (active) receipts.push({ operation: 'lifecycle' }); },
  },
  delegation: { handoff: async (input: WorktreeHandoff & WorkNoteSelection) => { receipts.push({ operation: 'handoff', input }); } },
} });

setProjects([project]);
onAddProject((input, settle) => {
  const child: Project = { ...project, ...input, id: 'child', parentProjectId: project.id, featureNoteDir: null };
  setProjects([project, child]);
  settle?.({ ok: true, project: child });
});
setAutopilotSnapshot({ parents: [owner], tasks: [{ id: 'task', parent, active: true, goal: 'Notes assignments', workers: [worker] }] });
setDelegations([{ id: worker.delegationId, main: mainView, spike: { ...mainView, ...worker, tabId: 'worker-tab',
  projectName: 'Worker', cwd: '/fixture/worker', worktree: true, available: false, connectionDead: true },
  intervening: false, progress: '', resultState: null, delivery: null,
  autopilot: { waiting: false, paused: false, ended: false, reports: [] } }]);

for (const [name, value] of Object.entries(buildThemeVars(getTheme('catppuccin-mocha')))) {
  document.documentElement.style.setProperty(name, value);
}

function Fixture() {
  const [view, setView] = useState<'notes' | 'autopilot'>('notes');
  return <>
    <nav aria-label="Test views">
      <button onClick={() => fixture.openWorktree()}>Open New Worktree</button>
      <button onClick={() => setView('notes')}>Open Notes</button>
      <button onClick={() => setView('autopilot')}>Open Autopilot</button>
    </nav>
    {view === 'notes' ? <NotesView /> : <RightPanel aria-label="Autopilot" header={<span className="right-panel-title">Autopilot</span>} onRequestClose={() => setView('notes')}>
      <AutopilotPanel owner={owner} projectName={project.name} onConfirmStop={() => {}} />
    </RightPanel>}
    <WorktreeDialog />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
