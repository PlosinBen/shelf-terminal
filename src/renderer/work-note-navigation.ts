import { SOURCE_PANE_TAB_ATTRIBUTE } from '@shared/authorization';
import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import type { NoteAssignmentView } from '@shared/note-assignment';
import { isWorktreeUnavailable } from '@shared/worktree';
import { flushSync } from 'react-dom';
import { getDelegations } from './delegationStore';
import { getDetachedProjects } from './project-window-state';
import { getActiveProjectId, getProjectById, getProjectIndexById, setActiveProjectById, setActiveTab, showProjectNotice } from './store';

export type NoteDestination = { projectId: string; rootId: string; noteId: string };

let revealNote: ((destination: NoteDestination, verify?: () => Promise<unknown>) => Promise<void>) | undefined;
let workerRowArrival: Animation | undefined;
const arrivals = new WeakMap<Element, Animation>();
export function registerNoteNavigation(reveal: NonNullable<typeof revealNote>) {
  revealNote = reveal;
  return () => { if (revealNote === reveal) revealNote = undefined; };
}

function navigationError(error: unknown) {
  const projectId = getActiveProjectId();
  if (projectId) showProjectNotice({ projectId, severity: 'warning', message: String(error) });
}

async function currentAssignment(projectId: string, expected: NoteAssignmentView) {
  const assignments = await window.shelfApi.autopilot.noteAssignments(projectId);
  const assignment = assignments.find(item => item.assignmentId === expected.assignmentId
    && item.delegationId === expected.delegationId && item.noteId === expected.noteId
    && item.rootId === expected.rootId && sameAgentView(item.worker, expected.worker));
  if (!assignment) throw new Error('The Work Note assignment has changed.');
  return assignment;
}

export async function openWorkNote(projectId: string, expected: NoteAssignmentView) {
  try {
    const note = await window.shelfApi.notes.getRoot(projectId, expected.noteId);
    const assignment = await currentAssignment(projectId, expected);
    if (!note || note.isDone) throw new Error('The Work Note is unavailable.');
    await revealNote?.({ projectId, rootId: assignment.rootId, noteId: assignment.noteId },
      () => currentAssignment(projectId, expected));
  } catch (error) {
    navigationError(error);
  }
}

export async function openReferenceNote(projectId: string, rootId: string, noteId: string) {
  try {
    if (!(await window.shelfApi.notes.getRoot(projectId, noteId))) throw new Error('The Reference Note is unavailable.');
    await revealNote?.({ projectId, rootId, noteId });
  } catch (error) {
    navigationError(error);
  }
}

export async function openAssignedWorker(projectId: string, expected: NoteAssignmentView) {
  try {
    const assignment = await currentAssignment(projectId, expected);
    openWorker(assignment.worker, assignment.delegationId);
  } catch (error) {
    navigationError(error);
  }
}

export function openWorker(worker: AgentViewRef, delegationId: string) {
  const project = getProjectById(worker.projectId);
  const projectIndex = getProjectIndexById(worker.projectId);
  const tabIndex = project?.tabs.findIndex(tab => tab.type === 'agent' && tab.sessionId === worker.agentViewId) ?? -1;
  const entry = getDelegations().entries.find(item => item.id === delegationId && sameAgentView(item.spike, worker));
  if (!project || project.folderInvalid || isWorktreeUnavailable(project)
    || projectIndex < 0 || tabIndex < 0 || !entry?.spike.available || entry.spike.connectionDead
    || entry.autopilot?.ended || getDetachedProjects().includes(project.id)) {
    navigationError('The assigned Worker conversation is unavailable in this window.');
    return;
  }
  const changed = getActiveProjectId() !== project.id || project.activeTabIndex !== tabIndex;
  const tab = project.tabs[tabIndex];
  if (changed) flushSync(() => {
    setActiveProjectById(project.id);
    setActiveTab(projectIndex, tabIndex);
  });
  const pane = document.querySelector<HTMLElement>(`[${SOURCE_PANE_TAB_ATTRIBUTE}="${CSS.escape(tab.id)}"] .agent-view`);
  const row = document.querySelector<HTMLElement>(`.sidebar-item[data-project-id="${CSS.escape(project.id)}"]`);
  const focusDestination = () => {
    if (!pane?.getClientRects().length) return;
    const activeTab = document.querySelector<HTMLElement>('.tab.active .tab-activate');
    pane.tabIndex = -1;
    (activeTab ?? pane).focus({ preventScroll: true });
  };
  // A newly visible conversation schedules its default composer focus.
  if (changed) requestAnimationFrame(focusDestination);
  else focusDestination();
  showNavigationArrival(pane?.closest('.terminal-view'), pane, changed, -6);
  row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  workerRowArrival?.cancel();
  showNavigationArrival(row);
  workerRowArrival = row ? arrivals.get(row) : undefined;
}

export function showNavigationArrival(frame?: Element | null, content?: Element | null, changed = false, offset = 6) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (frame) {
    arrivals.get(frame)?.cancel();
    const color = 'var(--accent)';
    const outline = `inset 0 0 0 2px ${color}`;
    arrivals.set(frame, frame.animate([{ boxShadow: outline }, { boxShadow: reduced ? outline : 'inset 0 0 0 2px transparent' }],
      { duration: 950 }));
  }
  if (changed && content && !reduced) {
    arrivals.get(content)?.cancel();
    arrivals.set(content, content.animate([{ opacity: .75, transform: `translateX(${offset}px)` },
      { opacity: 1, transform: 'translateX(0)' }], { duration: 200, easing: 'ease-out' }));
  }
}
