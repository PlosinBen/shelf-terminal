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
  skillsVisible: boolean;
  mcpVisible: boolean;
  backupVisible: boolean;
  settings: AppSettings;
  updateStatus: UpdateStatus;
  pmVisible: boolean;
  autopilotVisible: boolean;
  autopilotAttention: boolean;
  awayMode: boolean;
  pmActive: boolean;
  quickNoteVisible: boolean;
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
let skillsVisible = false;
let mcpVisible = false;
let backupVisible = false;
let settings: AppSettings = { ...DEFAULT_SETTINGS };
let updateStatus: UpdateStatus = { state: 'idle' };
let pmVisible = false;
let autopilotVisible = false;
let autopilotAttention = false;
let awayMode = false;
let pmActive = false;
let quickNoteVisible = false;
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
    skillsVisible,
    mcpVisible,
    backupVisible,
    settings,
    updateStatus,
    pmVisible,
    autopilotVisible,
    autopilotAttention,
    awayMode,
    pmActive,
    quickNoteVisible,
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
  settings = { ...settings, ...partial };
  publishUiSlice();
  window.shelfApi.settings.save(settings, baseline);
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

export type RightSidebarFeature = 'pm' | 'autopilot' | 'notes' | 'devtools' | 'skills' | 'mcp' | 'backup';

type EditorPanel = 'notes' | 'skills';
const panelExitHandlers = new Map<EditorPanel, () => Promise<boolean>>();
let panelExitPending = false;

export function registerRightPanelExit(feature: EditorPanel, canLeave: () => Promise<boolean>) {
  panelExitHandlers.set(feature, canLeave);
  return () => {
    if (panelExitHandlers.get(feature) === canLeave) panelExitHandlers.delete(feature);
  };
}

function rightSidebarVisibility(): Record<RightSidebarFeature, boolean> {
  return {
    pm: pmVisible, autopilot: autopilotVisible, notes: notesVisible, devtools: devToolsVisible,
    skills: skillsVisible, mcp: mcpVisible, backup: backupVisible,
  };
}

export function revealFirstAutopilotAssignment(foreground: boolean) {
  if (autopilotVisible) return;
  if (foreground && !panelExitPending && !Object.values(rightSidebarVisibility()).some(Boolean)) {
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
  if (panelExitPending) return;
  const visible = rightSidebarVisibility();
  const editor = notesVisible ? 'notes' : skillsVisible ? 'skills' : null;
  if (editor && (feature === editor || !visible[feature])) {
    const canLeave = panelExitHandlers.get(editor);
    if (canLeave) {
      panelExitPending = true;
      void canLeave().then((ok) => {
        if (!ok || panelExitHandlers.get(editor) !== canLeave) return;
        if (feature !== editor) flipRightSidebar(editor);
        flipRightSidebar(feature);
        publishUiSlice();
      }).finally(() => { panelExitPending = false; });
      return;
    }
    if (feature !== editor) flipRightSidebar(editor);
  }
  flipRightSidebar(feature);
  publishUiSlice();
}

function flipRightSidebar(feature: RightSidebarFeature) {
  switch (feature) {
    case 'pm':
      pmVisible = !pmVisible;
      break;
    case 'autopilot':
      autopilotVisible = !autopilotVisible;
      if (autopilotVisible) autopilotAttention = false;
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

export function openQuickNote() {
  quickNoteVisible = true;
  publishUiSlice();
}

export function closeQuickNote() {
  quickNoteVisible = false;
  publishUiSlice();
}

export function setAwayMode(on: boolean) {
  awayMode = on;
  publishUiSlice();
}

export function setPmActive(on: boolean) {
  pmActive = on;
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
  skillsVisible = false;
  mcpVisible = false;
  backupVisible = false;
  settings = { ...DEFAULT_SETTINGS };
  updateStatus = { state: 'idle' };
  pmVisible = false;
  autopilotVisible = false;
  autopilotAttention = false;
  awayMode = false;
  pmActive = false;
  quickNoteVisible = false;
  chatStage = null;
  processMemorySummary = null;
  publishUiSlice();
}
