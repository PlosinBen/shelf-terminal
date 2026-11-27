import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { taskSchema, type AutopilotTask, type TaskGrants, type TaskWorker } from '@shared/autopilot';
import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';

const document = z.object({ version: z.literal(1), tasks: z.array(taskSchema), released: z.array(taskSchema.shape.parent).default([]) });
/** Persist before publishing new authority. Active consent to resume is process-local. */
export class AutopilotTasks {
  private tasks: AutopilotTask[];
  private released: AgentViewRef[] = [];
  private active = new Set<string>();
  constructor(private file: string) {
    try {
      const saved = document.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
      this.tasks = saved.tasks;
      this.released = saved.released;
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.tasks = [];
    }
  }
  private save(tasks: AutopilotTask[], released = this.released) {
    const value = document.parse({ version: 1, tasks, released });
    const temp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temp, this.file);
    this.tasks = value.tasks;
    this.released = value.released;
  }
  list() { return this.tasks.map(task => ({ ...task, active: this.active.has(task.id) })); }
  get(id: string) {
    const task = this.tasks.find(t => t.id === id);
    if (!task) throw new Error('Autopilot task no longer exists');
    return task;
  }
  worker(ref: AgentViewRef) { return this.tasks.find(t => t.workers.some(w => sameAgentView(w, ref))); }
  require(id: string, caller: AgentViewRef, permission?: 'create' | 'attach' | 'merge' | 'close') {
    const task = this.get(id);
    if (!sameAgentView(task.parent, caller) || !this.active.has(id)) throw new Error('Autopilot requires its active parent and manual resume after restart');
    if (permission && !task.grants[permission]) throw new Error('Autopilot permission required: ' + permission);
    return task;
  }
  create(parent: AgentViewRef, goal: string, grants: TaskGrants, worker: TaskWorker) {
    if (this.worker(worker)) throw new Error('Worker already belongs to an Autopilot task');
    const id = crypto.randomUUID();
    this.save([...this.tasks, { id, parent, goal, grants, workers: [worker] }]);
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
    const task = this.tasks.find(t => t.workers.some(w => w.delegationId === delegationId));
    if (!task) return;
    const worker = task.workers.find(w => w.delegationId === delegationId)!;
    this.save(this.tasks.map(t => t.id === task.id ? { ...t, workers: t.workers.filter(w => w.delegationId !== delegationId) } : t),
      requireSelection ? [...this.released, worker] : this.released);
  }
  private replace(task: AutopilotTask) { this.save(this.tasks.map(t => t.id === task.id ? task : t)); }
  edit(id: string, grants: TaskGrants) { this.replace({ ...this.get(id), grants }); }
  pause(id: string) { this.active.delete(id); }
  resume(id: string) { this.get(id); this.active.add(id); }
  end(id: string) {
    const task = this.get(id);
    this.save(this.tasks.filter(t => t.id !== id), [...this.released, ...task.workers]);
    this.active.delete(id);
  }
}
