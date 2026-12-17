import type { WorkNoteSelection } from './note-assignment';

export const AUTOPILOT_FOLD_LABEL = 'Autopilot';

export function workerFoldLabel(workerLabel: string): string {
  return `Worker (${workerLabel})`;
}

export interface HandoffFold {
  label: string;
  subtitle: string;
  body: { content: string };
}

/** Shelf delegation is independent of provider turns and native background tasks. */
export const DELEGATION = {
  OP: {
    CANCEL: 'agent_delegation.cancel_work',
    SELECT: 'agent_delegation.select', START: 'agent_delegation.start', SEND: 'agent_delegation.send',
    LIST: 'agent_delegation.reports', GET: 'agent_delegation.get_report', CONSUME: 'agent_delegation.consume_report',
    STATUS: 'agent_delegation.status', PROGRESS: 'agent_delegation.progress', RESULT: 'agent_delegation.result',
  },
  TOOL: {
    CANCEL: 'shelf_cancel_delegation_work',
    SELECT: 'shelf_select_agent', START: 'shelf_start_delegation', SEND: 'shelf_send_delegation',
    LIST: 'shelf_list_reports', GET: 'shelf_get_report', CONSUME: 'shelf_consume_report',
    STATUS: 'shelf_delegation_status', PROGRESS: 'shelf_report_progress', RESULT: 'shelf_submit_result',
  },
  IPC: {
    CREATE: 'agent-delegation:created-worktree', CURRENT: 'agent-delegation:current', UPDATE: 'agent-delegation:update', ACTION: 'agent-delegation:action',
    PREPARE_CLOSE: 'agent-delegation:prepare-close', RENAME: 'agent-delegation:rename',
  },
  EVENT: { ACTION: 'agent-delegation:ui-action', RENAME: 'agent-delegation:ui-rename' },
  ACTION: { RESUME_REPORTS: 'resume-reports', SEND_REPORT: 'send-report', INTERVENE: 'intervene', RESUME: 'resume', EXTRACT: 'extract', STOP: 'stop' },
  DELIVERY: { RECEIVED: 'received', FAILED: 'failed', UNKNOWN: 'unknown' },
  RESULT: { READY: 'ready', EXTRACTING: 'extracting', UNKNOWN: 'unknown' },
  ERROR: {
    BUSY: 'busy',
    MISSING: 'Delegation no longer exists', FORBIDDEN: 'This View is not authorized for this delegation',
    INTERVENING: 'User intervention in progress; send work again after intervention ends',
    OCCUPIED: 'Agent View already has a delegation', RESULT_EXISTS: 'An uncollected result already exists',
    DISCARD: 'Uncollected result will be discarded; confirmation required',
  },
} as const;

export interface AgentViewRef { projectId: string; agentViewId: string }
export interface DelegationView extends AgentViewRef {
  tabId: string; displayName: string; projectName: string; cwd: string; provider: string;
  currentModel?: string; currentEffort?: string;
  worktree: boolean; available: boolean; running?: boolean; initError?: string; connectionDead?: boolean;
}
export type DeliveryReceipt = {
  state: typeof DELEGATION.DELIVERY[keyof typeof DELEGATION.DELIVERY]; error?: string;
};
export interface WorktreeHandoff extends WorkNoteSelection {
  parent: AgentViewRef; childProjectId: string; notePaths: string[];
  goal?: string; grants?: import('./autopilot').AutopilotPermissions; startupText?: string | null;
}
export interface ReportSummary {
  reportId: string; delegationId: string; child: AgentViewRef; workId?: string; summary: string;
}
export interface DelegationSnapshot {
  autopilot?: { waiting: boolean; paused: boolean; ended: boolean; reports: ReportSummary[]; initError?: string; noticeError?: string };
  id: string; main: DelegationView; spike: DelegationView; intervening: boolean;
  progress: string; resultState: typeof DELEGATION.RESULT[keyof typeof DELEGATION.RESULT] | null;
  delivery: DeliveryReceipt | null;
}
export interface DelegationPicker {
  requestId: string; caller: DelegationView; expiresAt?: number;
  candidates: Array<{ view: DelegationView; unavailableReason: string | null }>;
}
export interface DelegationUiAction {
  id: string; action: typeof DELEGATION.ACTION[keyof typeof DELEGATION.ACTION]; discard?: boolean; reportId?: string;
}
export function sameAgentView(a: AgentViewRef, b: AgentViewRef): boolean {
  return a.projectId === b.projectId && a.agentViewId === b.agentViewId;
}

export const AUTOPILOT_IPC = {
  CURRENT: 'autopilot:current', UPDATE: 'autopilot:update', CONTROL: 'autopilot:control',
  OPEN: 'autopilot:open-worker', REMOVE: 'autopilot:remove-project', SETTLE: 'autopilot:settle',
  STARTUP: 'autopilot:startup',
  NOTE_ASSIGNMENTS: 'notes:assignment-list', CHANGE_NOTE_ASSIGNMENT: 'notes:assignment-change',
  NOTE_ROUNDS: 'notes:assignment-rounds',
} as const;
