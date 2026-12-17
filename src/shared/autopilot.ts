import { AUTOPILOT_IPC, type AgentViewRef } from './agent-delegation';
import { z } from 'zod';
import { visibleAgentProviderEntries } from './agent-providers';
import { NOTE_ASSIGNMENT, workNoteFields } from './note-assignment';

export const AUTOPILOT_WORKER_ROLE = 'autopilot-worker';
export type AutopilotWorkerRole = typeof AUTOPILOT_WORKER_ROLE;

export const AUTOPILOT = {
  OP: {
    LIST: 'autopilot.list', CANDIDATES: 'autopilot.candidates', ATTACH: 'autopilot.attach',
    CREATE: 'autopilot.create', MERGE: 'autopilot.merge', CLOSE: 'autopilot.close',
    CHANGE_NOTE_ASSIGNMENT: NOTE_ASSIGNMENT.OP.CHANGE,
  },
  TOOL: {
    LIST: 'shelf_list_autopilots', CANDIDATES: 'shelf_list_worktree_agents', ATTACH: 'shelf_attach_worktree',
    CREATE: 'shelf_create_task_worktree', MERGE: 'shelf_merge_task_worktree', CLOSE: 'shelf_close_task_worktree',
  },
  IPC: AUTOPILOT_IPC,
  REPORT_STATE: { NORMAL: 'normal', WAITING: 'waiting', PAUSED: 'paused' },
  CONTROL: { PERMISSIONS: 'permissions', PAUSE_DELIVERY: 'pause-delivery', RESUME_DELIVERY: 'resume-delivery', RESUME: 'resume', END: 'end', RELEASE_WORKER: 'release-worker' },
} as const;

export const WORKTREE_STARTUP_MESSAGE = 'Read the following working notes, review their progress and pending tasks, and continue within the scope authorized in the notes.';
export const grantsSchema = z.object({
  attach: z.boolean(), target: z.string(), merge: z.boolean(), close: z.boolean(),
}).strict().refine(g => !(g.merge || g.close) || (g.target.trim() === g.target && !!g.target && !g.target.startsWith('-')), 'Select an explicit target branch');
export type AutopilotPermissions = z.infer<typeof grantsSchema>;
export const developmentGrants = (target = ''): AutopilotPermissions => ({ attach: false, target, merge: false, close: false });
const ref = z.object({ projectId: z.string().min(1), agentViewId: z.string().min(1) });
export const workerSchema = ref.extend({ delegationId: z.string().min(1), label: z.string(), workIds: z.array(z.string()).optional() });
export const taskSchema = z.object({
  id: z.string().min(1), goal: z.string().trim().min(1), parent: ref, workers: z.array(workerSchema),
});
export type TaskWorker = z.infer<typeof workerSchema>;
export type AutopilotTask = z.infer<typeof taskSchema>;
export type TaskView = AutopilotTask & { active: boolean; parentTabId?: string };
export interface AutopilotParent { parent: AgentViewRef; displayName?: string; grants: AutopilotPermissions; parentTabId?: string; parentAvailable: boolean; reportState: typeof AUTOPILOT.REPORT_STATE[keyof typeof AUTOPILOT.REPORT_STATE] }
export interface AutopilotSnapshot { parents: AutopilotParent[]; tasks: TaskView[] }
export const releaseWorkerSchema = z.object({
  kind: z.literal(AUTOPILOT.CONTROL.RELEASE_WORKER),
  parent: ref,
  taskId: taskSchema.shape.id,
  delegationId: workerSchema.shape.delegationId,
});
export type ReleaseWorker = z.infer<typeof releaseWorkerSchema>;
export type TaskControl =
  | { kind: typeof AUTOPILOT.CONTROL.PERMISSIONS; parent: AgentViewRef; grants: AutopilotPermissions }
  | { kind: typeof AUTOPILOT.CONTROL.PAUSE_DELIVERY; parent: AgentViewRef }
  | { kind: typeof AUTOPILOT.CONTROL.RESUME_DELIVERY; parent: AgentViewRef }
  | ReleaseWorker
  | { kind: typeof AUTOPILOT.CONTROL.RESUME | typeof AUTOPILOT.CONTROL.END; taskId: string };
export type DesktopWorkerRequest = {
  requestId: string; projectId: string; agentViewId: string;
};

const text = z.string().trim().min(1);
export const taskToolArgs = {
  LIST: z.object({}),
  CANDIDATES: z.object({ taskId: text.optional() }),
  ATTACH: z.object({ taskId: text.optional(), projectId: text, agentViewId: text, content: z.string().trim().optional(), ...workNoteFields }),
  CREATE: z.object({ taskId: text.optional().describe('Active task owned by this parent. Omit to create a task with its first worker.'), branch: text, content: text,
    provider: z.enum(visibleAgentProviderEntries(false).map(([id]) => id)).optional().describe('Worker provider. Omit to use the parent provider.'),
    profile: text.optional(), model: text.max(512).optional(), effort: text.max(512).optional(), notes: z.array(text).optional(), ...workNoteFields }),
  MERGE: z.object({ taskId: text, delegationId: text }),
  CLOSE: z.object({ taskId: text, delegationId: text }),
};
