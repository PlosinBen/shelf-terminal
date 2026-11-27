import { AUTOPILOT_IPC } from './agent-delegation';
import { z } from 'zod';

export const AUTOPILOT = {
  OP: {
    LIST: 'autopilot.list', CANDIDATES: 'autopilot.candidates', ATTACH: 'autopilot.attach',
    CREATE: 'autopilot.create', MERGE: 'autopilot.merge', CLOSE: 'autopilot.close',
  },
  TOOL: {
    LIST: 'shelf_list_autopilots', CANDIDATES: 'shelf_list_worktree_agents', ATTACH: 'shelf_attach_worktree',
    CREATE: 'shelf_create_task_worktree', MERGE: 'shelf_merge_task_worktree', CLOSE: 'shelf_close_task_worktree',
  },
  IPC: AUTOPILOT_IPC,
} as const;

export const WORKTREE_STARTUP_MESSAGE = 'Read the following working notes, review their progress and pending tasks, and continue within the scope authorized in the notes.';
export const grantsSchema = z.object({
  create: z.boolean(), attach: z.boolean(), target: z.string(), merge: z.boolean(), close: z.boolean(),
}).strict().refine(g => !(g.merge || g.close) || (g.target.trim() === g.target && !!g.target && !g.target.startsWith('-')), 'Select an explicit target branch');
export type TaskGrants = z.infer<typeof grantsSchema>;
export const developmentGrants = (target = ''): TaskGrants => ({ create: false, attach: false, target, merge: false, close: false });
const ref = z.object({ projectId: z.string().min(1), agentViewId: z.string().min(1) });
export const workerSchema = ref.extend({ delegationId: z.string().min(1), label: z.string(), workIds: z.array(z.string()).optional() });
export const taskSchema = z.object({
  id: z.string().min(1), goal: z.string().trim().min(1), parent: ref, grants: grantsSchema, workers: z.array(workerSchema),
});
export type TaskWorker = z.infer<typeof workerSchema>;
export type AutopilotTask = z.infer<typeof taskSchema>;
export type TaskView = AutopilotTask & { active: boolean; parentTabId?: string };
export type TaskControl =
  | { kind: 'permissions'; taskId: string; grants: TaskGrants }
  | { kind: 'resume' | 'end'; taskId: string };
export type DesktopWorkerRequest = {
  requestId: string; projectId: string; agentViewId: string;
};

const text = z.string().trim().min(1);
export const taskToolArgs = {
  LIST: z.object({}),
  CANDIDATES: z.object({ taskId: text }),
  ATTACH: z.object({ taskId: text, projectId: text, agentViewId: text, content: text }),
  CREATE: z.object({ taskId: text, branch: text, content: text, notes: z.array(text).optional() }),
  MERGE: z.object({ taskId: text, delegationId: text }),
  CLOSE: z.object({ taskId: text, delegationId: text }),
};
