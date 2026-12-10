import type { AutopilotWorkerRole } from './autopilot';

export const CONSULTANT_ROLE = 'consultant';
export type AgentSessionRole = AutopilotWorkerRole | typeof CONSULTANT_ROLE;

export const CONSULTATION_TOOL = {
  LIST: 'shelf_list_consultants',
  CONSULT: 'shelf_consult_agent',
  GET: 'shelf_get_consultation',
  STOP: 'shelf_stop_consultation',
  SUBMIT: 'shelf_submit_consultation',
} as const;

export const CONSULTATION_OP = {
  LIST: 'consultation.list',
  CONSULT: 'consultation.consult',
  GET: 'consultation.get',
  STOP: 'consultation.stop',
  SUBMIT: 'consultation.submit',
} as const;
