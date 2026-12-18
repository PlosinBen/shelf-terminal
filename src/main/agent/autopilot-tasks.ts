import { z } from 'zod';
import { developmentGrants, grantsSchema, taskSchema, type AutopilotTask, type AutopilotPermissions, type TaskWorker } from '@shared/autopilot';
import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import { VersionedFile, writeAtomic } from '../storage/versioned-file';
import { noteAssignmentSchema, workNoteRoundSchema, type NoteAssignment, type WorkNoteRound } from '@shared/note-assignment';

const parentSchema = z.object({ parent: taskSchema.shape.parent, grants: grantsSchema });
const document = z.object({
  version: z.literal(2), parents: z.array(parentSchema), tasks: z.array(taskSchema), released: z.array(taskSchema.shape.parent),
  assignments: z.array(noteAssignmentSchema).optional(), noteRounds: z.array(workNoteRoundSchema).optional(),
});
const legacyDocument = z.object({
  version: z.literal(1), tasks: z.array(taskSchema.extend({ grants: grantsSchema.safeExtend({ create: z.boolean() }) })),
  released: z.array(taskSchema.shape.parent).default([]),
});
type TaskState = z.infer<typeof document>;
const payloadKey = 'state';
const tasksFile = new VersionedFile<TaskState, TaskState>({
  version: 2,
  legacyVersions: [1],
  payloadKey,
  decode: envelope => document.parse(envelope[payloadKey]),
  migrateUnversioned(raw) {
    if (typeof raw !== 'object' || raw === null || !('version' in raw) || raw.version !== 1) {
      return document.parse(raw);
    }
    const legacy = legacyDocument.parse(raw);
    // A task grant never constituted consent for future tasks or other workers.
    const parents: TaskState['parents'] = [];
    for (const { parent } of legacy.tasks) {
      if (!parents.some(p => sameAgentView(p.parent, parent))) parents.push({ parent, grants: developmentGrants() });
    }
    return document.parse({ version: 2, tasks: legacy.tasks, released: legacy.released, parents });
  },
  encode: state => state,
});

/** Persist before publishing new authority. Task activity is process-local. */
export class AutopilotTasks {
  private tasks: AutopilotTask[] = [];
  private parents: z.infer<typeof parentSchema>[] = [];
  private released: AgentViewRef[] = [];
  private active = new Set<string>();
  private noteRounds: WorkNoteRound[] = [];
  private assignments: NoteAssignment[] = [];
  constructor(private file: string) {
    const saved = tasksFile.readSync(file);
    if (!saved) return;
    this.parents = saved.parents;
    this.released = saved.released;
    this.noteRounds = saved.noteRounds ?? [];
    this.assignments = saved.assignments ?? [];
    // Empty historical tasks have no workers to restore, regardless of why they emptied.
    // Parent grants and fresh-takeover requirements survive their retirement.
    this.tasks = saved.tasks.filter(t => t.workers.length);
  }
  private save(tasks: AutopilotTask[], released = this.released, parents = this.parents, assignments = this.assignments, noteRounds = this.noteRounds) {
    const value = document.parse({
      version: 2, tasks, released, parents,
      assignments: assignments.length ? assignments : undefined,
      noteRounds: noteRounds.length ? noteRounds : undefined,
    });
    tasksFile.readSync(this.file);
    const written = writeAtomic(this.file, tasksFile.encode(value), 'replace', { sync: true, mode: 0o600 });
    if (!written.ok) throw written.error.cause;
    this.tasks = value.tasks;
    this.parents = value.parents;
    this.released = value.released;
    this.assignments = value.assignments ?? [];
    this.noteRounds = value.noteRounds ?? [];
  }
  list() { return this.tasks.map(task => ({ ...task, active: this.active.has(task.id) })); }
  owners() { return this.parents; }
  permissions(parent: AgentViewRef) { return this.parents.find(p => sameAgentView(p.parent, parent))?.grants ?? developmentGrants(); }
  get(id: string) {
    const task = this.tasks.find(t => t.id === id);
    if (!task) throw new Error('Autopilot task no longer exists');
    return task;
  }
  worker(ref: AgentViewRef) { return this.tasks.find(t => t.workers.some(w => sameAgentView(w, ref))); }
  require(id: string, caller: AgentViewRef, permission?: 'attach' | 'merge' | 'close') {
    const task = this.get(id);
    if (!sameAgentView(task.parent, caller)) throw new Error('Autopilot requires its active parent');
    if (!this.isActive(id)) throw new Error('Autopilot requires its active parent. Recover a registered worker or resume coordination in Shelf.');
    if (permission && !this.permissions(caller)[permission]) throw new Error('Autopilot permission required: ' + permission);
    return task;
  }
  create(parent: AgentViewRef, goal: string, grants: AutopilotPermissions, worker: TaskWorker, selected = false) {
    if (this.worker(worker)) throw new Error('Worker already belongs to an Autopilot task');
    if (this.needsSelection(worker) && !selected) throw new Error('Select this worker in Shelf for a fresh takeover');
    const id = crypto.randomUUID();
    const parents = this.parents.some(p => sameAgentView(p.parent, parent)) ? this.parents : [...this.parents, { parent, grants }];
    this.save([...this.tasks, { id, parent, goal, workers: [worker] }], this.released.filter(w => !sameAgentView(w, worker)), parents);
    this.active.add(id);
    return id;
  }
  needsSelection(ref: AgentViewRef) { return this.released.some(w => sameAgentView(w, ref)); }
  add(id: string, worker: TaskWorker, selected = false) {
    if (this.worker(worker)) throw new Error('Worker already belongs to an Autopilot task');
    const task = this.get(id);
    if (this.needsSelection(worker) && !selected) throw new Error('Select this worker in the Shelf picker for a fresh takeover');
    this.save(this.tasks.map(t => t.id === id ? { ...task, workers: [...task.workers, worker] } : t),
      this.released.filter(w => !sameAgentView(w, worker)));
  }
  noteAssignments(rootId: string) { return this.assignments.filter(assignment => assignment.rootId === rootId); }
  noteAssignment(rootId: string, id: string) { return this.noteAssignments(rootId).find(assignment => assignment.noteId === id); }
  noteRound(delegationId: string, workId: string) {
    return this.noteRounds.find(round => round.delegationId === delegationId && round.workId === workId);
  }
  hasNoteRound(delegationId: string) { return this.noteRounds.some(round => round.delegationId === delegationId); }
  latestNoteRound(assignment: NoteAssignment) {
    const matches = (round: WorkNoteRound) => round.assignmentId === assignment.assignmentId
      && round.delegationId === assignment.delegationId && round.rootId === assignment.rootId
      && round.workNote.id === assignment.noteId;
    for (let index = this.noteRounds.length - 1; index >= 0; index--) {
      const round = this.noteRounds[index];
      if (matches(round)) return round;
    }
  }
  currentNoteRounds(rootId: string) {
    const latest = new Map(this.noteRounds.map(round => [round.assignmentId, round]));
    return this.noteAssignments(rootId).flatMap(assignment => {
      const round = latest.get(assignment.assignmentId);
      return round ? [round] : [];
    });
  }
  rollbackUndeliveredNote(delegationId: string, workId: string) {
    const round = this.noteRound(delegationId, workId);
    // A failed follow-up does not revoke an existing assignment.
    if (!round || round.assignmentId !== workId
      || this.noteRounds.some(other => other.assignmentId === workId && other.workId !== workId)) return;
    const current = this.noteAssignment(round.rootId, round.workNote.id);
    if (current?.assignmentId !== workId || current.acceptingRevision !== undefined) return;
    this.changeNoteAssignment(current);
    return round.rootId;
  }
  recordWork(worker: AgentViewRef, delegationId: string, workId: string, notes?: Pick<WorkNoteRound, 'rootId' | 'workNote' | 'referenceNotes'>) {
    const task = this.worker(worker);
    if (!task || !this.active.has(task.id)) throw new Error('Task no longer active');
    const bound = task.workers.find(w => w.delegationId === delegationId && sameAgentView(w, worker));
    if (!bound) throw new Error('Worker assignment has changed');
    const workers = task.workers.map(w => w === bound ? { ...w, workIds: [...(w.workIds ?? []), workId] } : w);
    const next = this.tasks.map(t => t.id === task.id ? { ...task, workers } : t);
    if (!notes) return this.save(next);
    const current = this.noteAssignment(notes.rootId, notes.workNote.id);
    if (current && (current.delegationId !== delegationId || current.acceptingRevision !== undefined)) throw new Error('Work Note is already assigned');
    const identity = {
      rootId: notes.rootId, taskId: task.id, delegationId, parent: task.parent, worker: bound,
      assignmentId: current?.assignmentId ?? workId,
    };
    this.save(next, this.released, this.parents,
      current ? this.assignments : [...this.assignments, { ...identity, noteId: notes.workNote.id }],
      [...this.noteRounds, { ...identity, ...notes, workId }]);
  }
  changeNoteAssignment(current: NoteAssignment, acceptingRevision?: number) {
    const saved = this.noteAssignment(current.rootId, current.noteId);
    if (saved?.assignmentId !== current.assignmentId || saved.acceptingRevision !== current.acceptingRevision) throw new Error('Work Note assignment changed');
    const assignments = this.assignments.flatMap(assignment => assignment !== saved ? [assignment]
      : acceptingRevision === undefined ? [] : [{ ...current, acceptingRevision }]);
    this.save(this.tasks, this.released, this.parents, assignments);
  }
  detach(delegationId: string, requireSelection = false) {
    const task = this.taskForDelegation(delegationId);
    if (task) this.removeWorker(task, delegationId, requireSelection, false);
  }
  releaseWorker(task: AutopilotTask, delegationId: string) {
    this.removeWorker(task, delegationId, true, !this.active.has(task.id));
  }
  completeClose(delegationId: string) {
    const task = this.taskForDelegation(delegationId);
    if (task) this.removeWorker(task, delegationId, false, true);
  }
  private taskForDelegation(delegationId: string) {
    return this.tasks.find(t => t.workers.some(w => w.delegationId === delegationId));
  }
  private removeWorker(task: AutopilotTask, delegationId: string, requireSelection: boolean, retireEmpty: boolean) {
    const worker = task.workers.find(w => w.delegationId === delegationId);
    if (!worker) throw new Error('Worker assignment has changed');
    const workers = task.workers.filter(w => w.delegationId !== delegationId);
    const retire = retireEmpty && !workers.length;
    this.requireNoPendingAcceptance(delegationId);
    this.save(this.tasks.flatMap(t => t.id !== task.id ? [t] : retire ? [] : [{ ...t, workers }]),
      requireSelection ? [...this.released, worker] : this.released, this.parents,
      this.assignments.filter(assignment => assignment.delegationId !== delegationId));
    if (retire) this.active.delete(task.id);
  }
  edit(parent: AgentViewRef, grants: AutopilotPermissions) {
    if (!this.parents.some(p => sameAgentView(p.parent, parent))) throw new Error('Unknown Autopilot parent');
    this.save(this.tasks, this.released, this.parents.map(p => sameAgentView(p.parent, parent) ? { parent, grants } : p));
  }
  isActive(id: string) { return this.active.has(id); }
  requireNoPendingAcceptance(delegationId: string) {
    if (this.assignments.some(assignment => assignment.delegationId === delegationId && assignment.acceptingRevision !== undefined)) {
      throw new Error('Finish the pending Work Note acceptance first');
    }
  }
  pause(id: string) { this.active.delete(id); }
  resume(id: string) { this.get(id); this.active.add(id); }
  end(id: string) {
    const task = this.get(id);
    for (const worker of task.workers) this.requireNoPendingAcceptance(worker.delegationId);
    this.save(this.tasks.filter(t => t.id !== id), [...this.released, ...task.workers], this.parents,
      this.assignments.filter(assignment => assignment.taskId !== id));
    this.active.delete(id);
  }
}
