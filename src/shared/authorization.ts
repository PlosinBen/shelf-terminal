import type { DelegationPicker } from './agent-delegation';
import type { BrowserOpenMeta, WebPermissionMeta } from './web-session';

export const AUTHORIZATION_IPC = {
  current: 'authorization:current',
  changed: 'authorization:changed',
  pane: 'authorization:pane',
} as const;

export const SOURCE_PANE_TAB_ATTRIBUTE = 'data-source-pane-tab';
export const AUTHORIZATION_TIMEOUT_MS = 5 * 60_000;
export type AuthorizationPane = { projectId: string; tabIds: string[] };
type Request = { requestId: string; projectId: string; tabId?: string; expiresAt: number };
export type AuthorizationRequest = Request & (
  | { kind: 'web-fetch'; meta: WebPermissionMeta }
  | { kind: 'browser-open'; meta: BrowserOpenMeta }
  | { kind: 'worker-authorization'; picker: DelegationPicker }
);
export type AuthorizationDecision = 'once' | 'always' | 'open' | 'deny' | number | null;
