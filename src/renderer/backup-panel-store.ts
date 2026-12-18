import { useSyncExternalStore } from 'react';
import type {
  BackupItemSummary,
  BackupListResult,
  BackupSource,
  ConfigBackupBinding,
  ImportItemSummary,
  BackupCategoryIssue,
  ImportListResult,
  ImportApplyResult,
} from '@shared/config-backup';

export type BackupPanelTab = 'backup' | 'import';
export type BackupPanelRequestKind =
  | 'load'
  | 'save-settings'
  | 'run'
  | 'find-import-sources'
  | 'load-import-source'
  | 'apply-import';

export interface BackupPanelRequestToken {
  sessionRevision: number;
  requestRevision: number;
}

interface BackupPanelState {
  sessionRevision: number;
  requestRevision: number;
  inventoryRevision: number;
  activeTab: BackupPanelTab;
  loaded: boolean;
  busy: BackupPanelRequestKind | null;
  binding: ConfigBackupBinding | null;
  suggestedLabel: string;
  configDraft: ConfigBackupBinding;
  configEditing: boolean;
  items: BackupItemSummary[];
  issues: BackupCategoryIssue[];
  selectedIds: string[];
  status: string | null;
  error: string | null;
  importUrl: string;
  importUrlSeeded: boolean;
  importSources: BackupSource[] | null;
  importSourceRevision: string | null;
  importItems: ImportItemSummary[] | null;
  importIssues: BackupCategoryIssue[];
  importSelectedIds: string[];
  importError: string | null;
  importFailure: Extract<ImportApplyResult, { ok: false }> | null;
  importStatus: string | null;
}

type Listener = () => void;
const listeners = new Set<Listener>();

function initialState(sessionRevision: number): BackupPanelState {
  return {
    sessionRevision,
    requestRevision: 0,
    inventoryRevision: 0,
    activeTab: 'backup',
    loaded: false,
    busy: null,
    binding: null,
    suggestedLabel: '',
    configDraft: { remoteUrl: '', machineLabel: '' },
    configEditing: false,
    items: [],
    issues: [],
    selectedIds: [],
    status: null,
    error: null,
    importUrl: '',
    importUrlSeeded: false,
    importSources: null,
    importSourceRevision: null,
    importItems: null,
    importIssues: [],
    importSelectedIds: [],
    importError: null,
    importFailure: null,
    importStatus: null,
  };
}

let state = initialState(0);

function publish(next: BackupPanelState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBackupPanelStore(): BackupPanelState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getBackupPanelSnapshot(): BackupPanelState {
  return state;
}

export function openBackupPanelSession(): void {
  publish(initialState(state.sessionRevision + 1));
}

export function closeBackupPanelSession(): void {
  publish(initialState(state.sessionRevision + 1));
}

export function setBackupActiveTab(activeTab: BackupPanelTab): void {
  if (activeTab === state.activeTab) return;
  const leavingPendingImport = state.busy === 'find-import-sources' || state.busy === 'load-import-source';
  publish({
    ...state,
    activeTab,
    ...(leavingPendingImport ? {
      requestRevision: state.requestRevision + 1,
      busy: null,
      importSourceRevision: state.importItems ? state.importSourceRevision : null,
    } : {}),
  });
}

export function startBackupPanelRequest(kind: BackupPanelRequestKind): BackupPanelRequestToken {
  const requestRevision = state.requestRevision + 1;
  publish({ ...state, requestRevision, busy: kind, status: null, error: null });
  return { sessionRevision: state.sessionRevision, requestRevision };
}

function isCurrent(token: BackupPanelRequestToken): boolean {
  return token.sessionRevision === state.sessionRevision
    && token.requestRevision === state.requestRevision;
}

export function acceptBackupPanelList(
  token: BackupPanelRequestToken,
  result: BackupListResult,
  status: string | null = null,
): boolean {
  if (!isCurrent(token)) return false;
  const validIds = new Set(result.items.filter((item) => item.valid).map((item) => item.id));
  const selectedIds = [...new Set(result.intent)].filter((id) => validIds.has(id));
  const configDraft = {
    remoteUrl: result.binding?.remoteUrl ?? '',
    machineLabel: result.binding?.machineLabel ?? result.suggestedLabel,
  };
  publish({
    ...state,
    loaded: true,
    busy: null,
    binding: result.binding,
    inventoryRevision: state.inventoryRevision + 1,
    suggestedLabel: result.suggestedLabel,
    configDraft,
    configEditing: false,
    items: result.items,
    issues: result.issues ?? [],
    selectedIds,
    status,
    error: null,
    importUrl: state.importUrlSeeded ? state.importUrl : (result.binding?.remoteUrl ?? ''),
    importUrlSeeded: true,
  });
  return true;
}

export function acceptBackupComparison(sessionRevision: number, items: BackupItemSummary[], issues: BackupCategoryIssue[]): boolean {
  if (sessionRevision !== state.sessionRevision || state.activeTab !== 'backup' || state.configEditing) return false;
  const valid = new Set(items.filter(item => item.valid).map(item => item.id));
  publish({ ...state, items, issues, error: null, selectedIds: state.selectedIds.filter(id => valid.has(id)) });
  return true;
}

export function failBackupPanelRequest(token: BackupPanelRequestToken, message: string): boolean {
  if (!isCurrent(token)) return false;
  publish({ ...state, loaded: true, busy: null, status: null, error: message });
  return true;
}

export function updateImportUrl(importUrl: string): void {
  publish({
    ...state,
    requestRevision: state.requestRevision + 1,
    busy: null,
    importUrl,
    importSources: null,
    importSourceRevision: null,
    importItems: null,
    importIssues: [],
    importSelectedIds: [],
    importError: null,
    importFailure: null,
    importStatus: null,
  });
}

export function startImportSourceDiscovery(): BackupPanelRequestToken {
  const token = startBackupPanelRequest('find-import-sources');
  publish({
    ...state,
    importSources: null,
    importSourceRevision: null,
    importItems: null,
    importIssues: [],
    importSelectedIds: [],
    importError: null,
    importFailure: null,
    importStatus: null,
  });
  return token;
}

export function acceptImportSources(
  token: BackupPanelRequestToken,
  sources: BackupSource[],
): boolean {
  if (!isCurrent(token)) return false;
  publish({
    ...state,
    busy: null,
    importSources: sources,
    importSourceRevision: null,
    importItems: null,
    importIssues: [],
    importSelectedIds: [],
    importError: null,
    importFailure: null,
    importStatus: null,
  });
  return true;
}

export function startImportSourceLoad(sourceRevision: string, preserve = false): BackupPanelRequestToken {
  const token = startBackupPanelRequest('load-import-source');
  publish({
    ...state,
    importSourceRevision: sourceRevision || null,
    importItems: preserve ? state.importItems : null,
    importIssues: preserve ? state.importIssues : [],
    importSelectedIds: preserve ? state.importSelectedIds : [],
    importError: null,
    importFailure: null,
    importStatus: null,
    busy: sourceRevision ? state.busy : null,
  });
  return token;
}

export function acceptImportItems(
  token: BackupPanelRequestToken,
  result: ImportListResult,
): boolean {
  if (!isCurrent(token)) return false;
  publish({
    ...state,
    busy: null,
    importItems: result.items,
    importIssues: result.issues,
    importSelectedIds: state.importSelectedIds.filter(id => result.items.some(item => item.valid && item.id === id)),
    importError: null,
    importFailure: null,
    importStatus: null,
  });
  return true;
}

export function failImportPanelRequest(token: BackupPanelRequestToken, message: string): boolean {
  if (!isCurrent(token)) return false;
  publish({ ...state, busy: null, importError: message, importFailure: null, importStatus: null });
  return true;
}

export function toggleImportItemSelection(id: string): void {
  const item = state.importItems?.find((candidate) => candidate.id === id);
  if (!item?.valid || state.busy === 'load-import-source' || state.busy === 'apply-import') return;
  const selected = new Set(state.importSelectedIds);
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  publish({
    ...state,
    importSelectedIds: (state.importItems ?? [])
      .map((candidate) => candidate.id)
      .filter((candidateId) => selected.has(candidateId)),
    importError: null,
    importFailure: null,
    importStatus: null,
  });
}

export function selectAllValidImportItems(): void {
  publish({
    ...state,
    importSelectedIds: (state.importItems ?? [])
      .filter((item) => item.valid)
      .map((item) => item.id),
    importError: null,
    importFailure: null,
    importStatus: null,
  });
}

export function startImportApply(): BackupPanelRequestToken {
  const token = startBackupPanelRequest('apply-import');
  publish({ ...state, importError: null, importFailure: null, importStatus: null });
  return token;
}

export function acceptImportApplyFailure(
  token: BackupPanelRequestToken,
  failure: Extract<ImportApplyResult, { ok: false }>,
): boolean {
  if (!isCurrent(token)) return false;
  publish({
    ...state,
    busy: null,
    importError: null,
    importFailure: failure,
    importStatus: null,
  });
  return true;
}

export function acceptImportApplySuccess(
  token: BackupPanelRequestToken,
  result: Extract<ImportApplyResult, { ok: true }>,
  refreshed: ImportListResult | null,
  selectedCount: number,
  refreshError?: string,
): boolean {
  if (!isCurrent(token)) return false;
  publish({
    ...state,
    busy: null,
    importItems: refreshed?.items ?? state.importItems,
    importIssues: refreshed?.issues ?? state.importIssues,
    importSelectedIds: [],
    importError: refreshError ?? null,
    importFailure: null,
    importStatus: `Imported ${selectedCount} item${selectedCount === 1 ? '' : 's'}; ${result.itemsChanged.length} changed.`,
  });
  return true;
}

export function beginBackupConfigEdit(): void {
  const configDraft = {
    remoteUrl: state.binding?.remoteUrl ?? '',
    machineLabel: state.binding?.machineLabel ?? state.suggestedLabel,
  };
  publish({ ...state, configDraft, configEditing: true, error: null });
}

export function cancelBackupConfigEdit(): void {
  const configDraft = {
    remoteUrl: state.binding?.remoteUrl ?? '',
    machineLabel: state.binding?.machineLabel ?? state.suggestedLabel,
  };
  publish({ ...state, configDraft, configEditing: false, error: null });
}

export function updateBackupConfigDraft(patch: Partial<ConfigBackupBinding>): void {
  publish({ ...state, configDraft: { ...state.configDraft, ...patch }, status: null, error: null });
}

export function toggleBackupItemSelection(id: string): void {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item?.valid || state.busy === 'run') return;
  const selected = new Set(state.selectedIds);
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  const selectedIds = state.items
    .map((candidate) => candidate.id)
    .filter((candidateId) => selected.has(candidateId));
  publish({
    ...state,
    selectedIds,
    status: null,
    error: null,
  });
}

export function isBackupConfigDirty(snapshot: BackupPanelState = state): boolean {
  const savedUrl = snapshot.binding?.remoteUrl ?? '';
  const savedLabel = snapshot.binding?.machineLabel ?? snapshot.suggestedLabel;
  return snapshot.configDraft.remoteUrl !== savedUrl
    || snapshot.configDraft.machineLabel !== savedLabel;
}
