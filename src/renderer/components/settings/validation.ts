import { createContext, useContext } from 'react';
import { DEFAULT_SETTINGS, validCommandPreviewLines } from '@shared/defaults';
import { PM_PROVIDERS, type AppSettings } from '@shared/types';

export const SETTINGS_TABS = {
  general: 'General',
  worktree: 'Worktree',
  terminal: 'Terminal',
  agent: 'Agent',
  models: 'Model Catalog',
  pm: 'PM Agent',
  web: 'Web',
  shortcuts: 'Shortcuts',
};

export type SettingsTab = keyof typeof SETTINGS_TABS;

interface FieldIssue {
  tab: SettingsTab;
  id: string;
  label: string;
  message: string;
}

interface NumberField {
  tab: SettingsTab;
  id: string;
  label: string;
  min: number;
  max?: number;
  fractional?: boolean;
}

export const NUMBER_FIELDS = {
  defaultMaxTabs: { tab: 'general', id: 'default-max-tabs', label: 'Max Tabs', min: 1, max: 20 },
  maxProjectWindows: { tab: 'general', id: 'max-project-windows', label: 'Max Project Windows', min: 1 },
  maxUploadSizeMB: { tab: 'general', id: 'max-upload-size', label: 'Max Upload Size (MB)', min: 1, max: 2048 },
  fontSize: { tab: 'terminal', id: 'terminal-font-size', label: 'Font Size', min: 8, max: 32 },
  scrollback: { tab: 'terminal', id: 'scrollback-lines', label: 'Scrollback Lines', min: 100, max: 100000 },
  commandPreviewLines: { tab: 'agent', id: 'command-preview-lines', label: 'Command output preview lines', min: 1 },
  agentMessageGap: { tab: 'agent', id: 'agent-message-gap', label: 'Message spacing (px)', min: 0, fractional: true },
  agentInMemoryMaxMessages: { tab: 'agent', id: 'in-memory-messages', label: 'In-Memory Messages', min: 50, max: 10000 },
  agentHistorySaveThrottleMs: { tab: 'agent', id: 'save-throttle', label: 'Save Throttle (ms)', min: 0, max: 60000 },
  agentIdleTeardownMinutes: { tab: 'agent', id: 'idle-teardown', label: 'Idle Teardown (min)', min: 0, max: 180 },
} satisfies Record<string, NumberField>;

export type NumberFieldKey = keyof typeof NUMBER_FIELDS;

const numberKeys = Object.keys(NUMBER_FIELDS) as NumberFieldKey[];

export const FONT_FIELDS = {
  interfaceFontFamily: { id: 'interface-font', label: 'Interface Font' },
  fontFamily: { id: 'monospace-font', label: 'Monospace Font' },
};

export const WORKTREE_MESSAGE_ID = 'worktree-default-message';
export const PM_FIELDS = {
  provider: 'pm-provider',
  baseURL: 'pm-base-url',
  apiKey: 'pm-api-key',
  model: 'pm-model',
  botToken: 'pm-bot-token',
  chatId: 'pm-chat-id',
};

export const SettingsIssueContext = createContext<FieldIssue | undefined>(undefined);
export const SETTINGS_FIELD_ERROR_ID = 'settings-field-error';

export function useSettingsFieldErrors() {
  const issue = useContext(SettingsIssueContext);
  return (id: string) => issue?.id === id
    ? { 'aria-invalid': true as const, 'aria-describedby': SETTINGS_FIELD_ERROR_ID }
    : {};
}

export function validPmBaseURL(value: string): boolean {
  const url = URL.parse(value);
  return url?.protocol === 'https:' || url?.protocol === 'http:';
}

export function firstSettingsIssue(draft: AppSettings, baseline: AppSettings): FieldIssue | undefined {
  for (const key of ['interfaceFontFamily', 'fontFamily'] as const) {
    if (draft[key] !== baseline[key] && !CSS.supports('font-family', draft[key])) {
      const { id, label } = FONT_FIELDS[key];
      return { tab: 'general', id: id + '-stack', label: label + ' stack', message: 'Enter a valid CSS font stack or select Default.' };
    }
  }

  const numericIssues = numberKeys.flatMap(key => {
    const field: NumberField = NUMBER_FIELDS[key];
    const value = draft[key];
    // Preserve untouched values from older settings files. Clearing a number
    // produces NaN in the draft, distinct from an omitted optional field.
    if (Object.is(value, baseline[key]) || value === undefined) return [];
    const valid = key === 'commandPreviewLines' ? validCommandPreviewLines(value)
      : (field.fractional ? Number.isFinite(value) : Number.isSafeInteger(value))
        && value >= field.min && (field.max === undefined || value <= field.max);
    if (valid) return [];
    const kind = field.fractional ? 'a finite number' : 'a whole number';
    const range = field.max === undefined ? `${field.min} or greater` : `from ${field.min} to ${field.max}`;
    return [{ ...field, message: `Enter ${kind} ${range}.` }];
  });
  const generalIssue = numericIssues.find(issue => issue.tab === 'general');
  if (generalIssue) return generalIssue;

  if (draft.worktreeStartupText !== undefined && !draft.worktreeStartupText.trim()) {
    return { tab: 'worktree', id: WORKTREE_MESSAGE_ID, label: 'Default message', message: 'Enter a message or reset to the built-in message.' };
  }
  if (numericIssues.length) return numericIssues[0];

  const pm = draft.pmProvider;
  if (pm && pm !== baseline.pmProvider) {
    const provider = PM_PROVIDERS.find(item => item.id === pm.provider);
    if (!provider) return { tab: 'pm', id: PM_FIELDS.provider, label: 'Provider', message: 'Select a provider.' };
    if (pm.baseURL && !validPmBaseURL(pm.baseURL)) {
      return { tab: 'pm', id: PM_FIELDS.baseURL, label: 'Base URL', message: 'Enter an HTTP or HTTPS URL, or clear the override.' };
    }
    if (!provider.dynamicModelList && !pm.baseURL && !pm.apiKey.trim()) {
      return { tab: 'pm', id: PM_FIELDS.apiKey, label: 'API Key', message: 'Enter an API key for this provider.' };
    }
    if (!pm.model.trim()) return { tab: 'pm', id: PM_FIELDS.model, label: 'Model', message: 'Select a model.' };
  }

  const telegram = draft.telegram;
  if (telegram && telegram !== baseline.telegram) {
    if (telegram.botToken && !telegram.botToken.trim()) {
      return { tab: 'pm', id: PM_FIELDS.botToken, label: 'Bot Token', message: 'Enter a Bot Token or clear the field.' };
    }
    if (telegram.chatId && !telegram.chatId.trim()) {
      return { tab: 'pm', id: PM_FIELDS.chatId, label: 'Chat ID', message: 'Enter a Chat ID or clear the field.' };
    }
    if (telegram.botToken && !telegram.chatId) return { tab: 'pm', id: PM_FIELDS.chatId, label: 'Chat ID', message: 'Enter a Chat ID or clear both Telegram fields.' };
    if (telegram.chatId && !telegram.botToken) return { tab: 'pm', id: PM_FIELDS.botToken, label: 'Bot Token', message: 'Enter a Bot Token or clear both Telegram fields.' };
  }
}

export function settingsNumberValue(key: NumberFieldKey, draft: AppSettings) {
  const value = draft[key] ?? DEFAULT_SETTINGS[key];
  return Number.isFinite(value) ? value : '';
}
