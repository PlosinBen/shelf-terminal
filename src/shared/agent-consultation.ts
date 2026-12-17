import { NOTES_TOOL } from './markdown-note';
import type { AutopilotWorkerRole } from './autopilot';
import { providerLabel } from './agent-providers';
import type { AgentProvider } from './types';

export const CONSULTANT_ROLE = 'consultant';
export const CONSULTATION_FOLD_LABEL = 'Consult';
const CONSULTATION_FOLD_PREFIX = `${CONSULTATION_FOLD_LABEL} (`;

export function consultationFoldLabel(provider: AgentProvider): string {
  return `${CONSULTATION_FOLD_PREFIX}${providerLabel(provider)})`;
}

export function isConsultationFoldLabel(label: string): boolean {
  return label === CONSULTATION_FOLD_LABEL
    || (label.startsWith(CONSULTATION_FOLD_PREFIX) && label.endsWith(')')
      && label.length > CONSULTATION_FOLD_PREFIX.length + 1);
}
export type AgentSessionRole = AutopilotWorkerRole | typeof CONSULTANT_ROLE;

export const CONSULTATION_TOOL = {
  LIST: 'shelf_list_consultants',
  CONSULT: 'shelf_consult_agent',
  GET: 'shelf_get_consultation',
  STOP: 'shelf_stop_consultation',
  SUBMIT: 'shelf_submit_consultation',
} as const;

export const CONSULTANT_SHELF_TOOLS = [NOTES_TOOL.LIST, NOTES_TOOL.GET, CONSULTATION_TOOL.SUBMIT] as const;

export const CONSULTATION_OP = {
  LIST: 'consultation.list',
  CONSULT: 'consultation.consult',
  GET: 'consultation.get',
  STOP: 'consultation.stop',
  SUBMIT: 'consultation.submit',
} as const;

export function isConsultationOperation(op: string): boolean {
  return Object.values<string>(CONSULTATION_OP).includes(op);
}

export interface ConsultationSnapshot {
  consultationId: string;
  ownerTabId: string;
  ownerAgentViewId: string;
  projectId: string;
  provider: import('./types').AgentProvider;
  requestedModel?: string;
  confirmedModel?: string;
  state: 'starting' | 'running' | 'idle' | 'completed' | 'failed';
  hibernated?: boolean;
  activity?: string;
  startedAt: number;
  settledAt?: number;
  conclusion?: string;
  error?: string;
  readyForReview?: boolean;
  waitingForDelivery?: boolean;
  dismissed: boolean;
}

export interface ConsultationRawEvent {
  consultationId: string;
  /** Zero-based offset in this consultation's history. */
  offset: number;
  event: { type: string; [field: string]: unknown };
}

export interface ConsultationApi {
  list(tabId: string): Promise<ConsultationSnapshot[]>;
  owners(projectId: string): Promise<string[]>;
  getHistory(tabId: string, consultationId: string): Promise<ConsultationRawEvent[]>;
  dismiss(tabId: string, consultationId: string): Promise<boolean>;
  onUpdate(callback: (tabId: string, snapshot: ConsultationSnapshot) => void): () => void;
  onRawEvent(callback: (tabId: string, event: ConsultationRawEvent) => void): () => void;
}
