import { z } from 'zod';
import { developmentGrants, grantsSchema, taskSchema, type AutopilotTask, type AutopilotPermissions, type TaskWorker } from '@shared/autopilot';
import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import { VersionedFile, writeAtomic } from '../storage/versioned-file';

const parentSchema = z.object({ parent: taskSchema.shape.parent, grants: grantsSchema });
const document = z.object({ version: z.literal(2), parents: z.array(parentSchema), tasks: z.array(taskSchema), released: z.array(taskSchema.shape.parent) });
const legacyDocument = z.object({
  version: z.literal(1), tasks: z.array(taskSchema.extend({ grants: grantsSchema.safeExtend({ create: z.boolean() }) })),
  released: z.array(taskSchema.shape.parent).default([]),
});
type TaskState = z.infer<typeof document>;
const payloadKey = 'state';
const tasksFile = new VersionedFile<TaskState, TaskState>({
  version: 1,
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
  constructor(private file: string) {
    const saved = tasksFile.readSync(file);
    if (!saved) return;
    this.parents = saved.parents;
    this.released = saved.released;
    // Empty historical tasks have no workers to restore, regardless of why they emptied.
    // Parent grants and fresh-takeover requirements survive their retirement.
    this.tasks = saved.tasks.filter(t => t.workers.length);
  }
  private save(tasks: AutopilotTask[], released = this.released, parents = this.parents) {
    const value = document.parse({ version: 2, tasks, released, parents });
    tasksFile.readSync(this.file);
    const written = writeAtomic(this.file, tasksFile.encode(value), 'replace', { sync: true, mode: 0o600 });
    if (!written.ok) throw written.error.cause;
    this.tasks = value.tasks;
    this.parents = value.parents;
    this.released = value.released;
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
  recordWork(worker: AgentViewRef, delegationId: string, workId: string) {
    const task = this.worker(worker);
    if (!task || !this.active.has(task.id)) throw new Error('Task no longer active');
    const bound = task.workers.find(w => w.delegationId === delegationId && sameAgentView(w, worker));
    if (!bound) throw new Error('Worker assignment has changed');
    this.replace({ ...task, workers: task.workers.map(w => w === bound ? { ...w, workIds: [...(w.workIds ?? []), workId] } : w) });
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
    this.save(this.tasks.flatMap(t => t.id !== task.id ? [t] : retire ? [] : [{ ...t, workers }]),
      requireSelection ? [...this.released, worker] : this.released);
    if (retire) this.active.delete(task.id);
  }
  private replace(task: AutopilotTask) { this.save(this.tasks.map(t => t.id === task.id ? task : t)); }
  edit(parent: AgentViewRef, grants: AutopilotPermissions) {
    if (!this.parents.some(p => sameAgentView(p.parent, parent))) throw new Error('Unknown Autopilot parent');
    this.save(this.tasks, this.released, this.parents.map(p => sameAgentView(p.parent, parent) ? { parent, grants } : p));
  }
  isActive(id: string) { return this.active.has(id); }
  pause(id: string) { this.active.delete(id); }
  resume(id: string) { this.get(id); this.active.add(id); }
  end(id: string) {
    const task = this.get(id);
    this.save(this.tasks.filter(t => t.id !== id), [...this.released, ...task.workers]);
    this.active.delete(id);
  }
}
