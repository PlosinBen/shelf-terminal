import type { AppSettings, UpdateStatus } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { mergeSettingsDraft } from '@shared/settings-draft';
import type { ProcessMemorySummary } from '@shared/process-memory';
import { closeBackupPanelSession, openBackupPanelSession } from './backup-panel-store';
import { emitStoreChange } from './store-core';

export interface ChatStage {
  projectId: string;
  text: string;
  images: string[];
}

export interface UiSliceSnapshot {
  appExitPreparing: boolean;
  sidebarVisible: boolean;
  settingsVisible: boolean;
  searchVisible: boolean;
  commandPickerVisible: boolean;
  devToolsVisible: boolean;
  notesVisible: boolean;
  gitVisible: boolean;
  skillsVisible: boolean;
  mcpVisible: boolean;
  backupVisible: boolean;
  settings: AppSettings;
  updateStatus: UpdateStatus;
  autopilotVisible: boolean;
  autopilotAttention: boolean;
  quickNoteProjectId: string | null;
  chatStage: ChatStage | null;
  processMemorySummary: ProcessMemorySummary | null;
}

let sidebarVisible = true;
let appExitPreparing = false;
let settingsVisible = false;
let searchVisible = false;
let commandPickerVisible = false;
let devToolsVisible = false;
let notesVisible = false;
let gitVisible = false;
let skillsVisible = false;
let mcpVisible = false;
let backupVisible = false;
let settings: AppSettings = { ...DEFAULT_SETTINGS };
let updateStatus: UpdateStatus = { state: 'idle' };
let autopilotVisible = false;
let autopilotAttention = false;
let quickNoteProjectId: string | null = null;
let chatStage: ChatStage | null = null;
let processMemorySummary: ProcessMemorySummary | null = null;

function publishUiSlice() {
  emitStoreChange();
}

export function getUiSliceSnapshot(): UiSliceSnapshot {
  return {
    appExitPreparing,
    sidebarVisible,
    settingsVisible,
    searchVisible,
    commandPickerVisible,
    devToolsVisible,
    notesVisible,
    gitVisible,
    skillsVisible,
    mcpVisible,
    backupVisible,
    settings,
    updateStatus,
    autopilotVisible,
    autopilotAttention,
    quickNoteProjectId,
    chatStage,
    processMemorySummary,
  };
}

export function setAppExitPreparing(value: boolean) {
  appExitPreparing = value;
  publishUiSlice();
}

export function toggleProjectList() {
  sidebarVisible = !sidebarVisible;
  publishUiSlice();
}

export function setSettings(nextSettings: AppSettings) {
  settings = nextSettings;
  publishUiSlice();
}

export function updateSettings(partial: Partial<AppSettings>) {
  const baseline = settings;
  const draft = { ...settings, ...partial };
  setSettings(draft);
  void window.shelfApi.settings.save(draft, baseline).then(saved => {
    if (settings === draft) setSettings(saved);
  }).catch(async (error: unknown) => {
    console.error('Could not save settings', error);
    if (settings !== draft) return;
    const saved = await window.shelfApi.settings.load().catch(() => baseline);
    if (settings === draft) setSettings(saved);
  });
}

export async function saveSettingsDraft(baseline: AppSettings, draft: AppSettings) {
  const beforeSave = settings;
  const saved = await window.shelfApi.settings.save(draft, baseline);
  setSettings(mergeSettingsDraft(beforeSave, settings, saved));
}

export function toggleSettings() {
  settingsVisible = !settingsVisible;
  publishUiSlice();
}

export function getSettings(): AppSettings {
  return settings;
}

export function toggleSearch() {
  searchVisible = !searchVisible;
  publishUiSlice();
}

export function closeSearch() {
  searchVisible = false;
  publishUiSlice();
}

export function toggleCommandPicker() {
  commandPickerVisible = !commandPickerVisible;
  publishUiSlice();
}

export function closeCommandPicker() {
  commandPickerVisible = false;
  publishUiSlice();
}

export type RightSidebarFeature = 'autopilot' | 'notes' | 'git' | 'devtools' | 'skills' | 'mcp' | 'backup';

type EditorPanel = 'notes' | 'skills';
const panelExitHandlers = new Map<EditorPanel, () => Promise<boolean>>();
const pendingPanelExits = new Set<EditorPanel>();

export function registerRightPanelExit(feature: EditorPanel, canLeave: () => Promise<boolean>) {
  panelExitHandlers.set(feature, canLeave);
  return () => {
    if (panelExitHandlers.get(feature) === canLeave) panelExitHandlers.delete(feature);
  };
}

function rightSidebarVisibility(): Record<RightSidebarFeature, boolean> {
  return {
    autopilot: autopilotVisible, notes: notesVisible, git: gitVisible, devtools: devToolsVisible,
    skills: skillsVisible, mcp: mcpVisible, backup: backupVisible,
  };
}

export function revealFirstAutopilotAssignment(foreground: boolean) {
  if (autopilotVisible) return;
  if (foreground && !Object.values(rightSidebarVisibility()).some(Boolean)) {
    flipRightSidebar('autopilot');
  } else {
    autopilotAttention = true;
  }
  publishUiSlice();
}

export function closeRightSidebar(feature: RightSidebarFeature) {
  if (rightSidebarVisibility()[feature]) toggleRightSidebar(feature);
}

export function toggleRightSidebar(feature: RightSidebarFeature) {
  if ((feature === 'notes' || feature === 'skills') && rightSidebarVisibility()[feature]) {
    if (pendingPanelExits.has(feature)) return;
    const canLeave = panelExitHandlers.get(feature);
    if (canLeave) {
      pendingPanelExits.add(feature);
      void canLeave().then((ok) => {
        if (!ok || panelExitHandlers.get(feature) !== canLeave) return;
        flipRightSidebar(feature);
        publishUiSlice();
      }).finally(() => { pendingPanelExits.delete(feature); });
      return;
    }
  }
  flipRightSidebar(feature);
  publishUiSlice();
}

function flipRightSidebar(feature: RightSidebarFeature) {
  switch (feature) {
    case 'autopilot':
      autopilotVisible = !autopilotVisible;
      if (autopilotVisible) autopilotAttention = false;
      break;
    case 'git':
      gitVisible = !gitVisible;
      break;
    case 'notes':
      notesVisible = !notesVisible;
      break;
    case 'devtools':
      devToolsVisible = !devToolsVisible;
      break;
    case 'skills':
      skillsVisible = !skillsVisible;
      break;
    case 'mcp':
      mcpVisible = !mcpVisible;
      break;
    case 'backup':
      backupVisible = !backupVisible;
      if (backupVisible) openBackupPanelSession();
      else closeBackupPanelSession();
      break;
  }
}

export function openQuickNote(projectId: string) {
  quickNoteProjectId = projectId;
  publishUiSlice();
}

export function closeQuickNote() {
  quickNoteProjectId = null;
  publishUiSlice();
}

export function setProcessMemorySummary(summary: ProcessMemorySummary) {
  processMemorySummary = summary;
  publishUiSlice();
}

export function setUpdateStatus(status: UpdateStatus) {
  updateStatus = status;
  publishUiSlice();
}

export function setChatStage(stage: ChatStage | null) {
  chatStage = stage;
  publishUiSlice();
}

export function resetUiStoreForTests() {
  appExitPreparing = false;
  sidebarVisible = true;
  settingsVisible = false;
  searchVisible = false;
  commandPickerVisible = false;
  devToolsVisible = false;
  notesVisible = false;
  gitVisible = false;
  skillsVisible = false;
  mcpVisible = false;
  backupVisible = false;
  settings = { ...DEFAULT_SETTINGS };
  updateStatus = { state: 'idle' };
  autopilotVisible = false;
  autopilotAttention = false;
  quickNoteProjectId = null;
  chatStage = null;
  processMemorySummary = null;
  publishUiSlice();
}
