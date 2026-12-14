import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentHistoryApi, AgentMsg } from '@shared/agent-history';

const api = {
  loadLatest: vi.fn<AgentHistoryApi['loadLatest']>(),
  saveDelta: vi.fn<AgentHistoryApi['saveDelta']>(),
  clearSession: vi.fn<AgentHistoryApi['clearSession']>(),
  getMigrationStatus: vi.fn<AgentHistoryApi['getMigrationStatus']>(),
  importLegacyBatch: vi.fn<AgentHistoryApi['importLegacyBatch']>(),
  completeMigration: vi.fn<AgentHistoryApi['completeMigration']>(),
} satisfies AgentHistoryApi;
const indexedDB = { databases: vi.fn(), open: vi.fn(), deleteDatabase: vi.fn() };

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal('window', { shelfApi: { agentHistory: api }, indexedDB });
  api.getMigrationStatus.mockResolvedValue(true);
  api.loadLatest.mockResolvedValue([]);
});

afterEach(() => vi.unstubAllGlobals());

it('skips IndexedDB after migration and revives interrupted folds', async () => {
  const { loadAgentMessagesLatest } = await import('./agent-history');
  const fold: AgentMsg = { id: 'read', type: 'fold_text', label: 'Read', timestamp: 1 };
  api.loadLatest.mockResolvedValue([fold]);
  await expect(loadAgentMessagesLatest('session', 20)).resolves.toEqual([
    { ...fold, errorMessage: 'Session ended before completion' },
  ]);
  expect(api.loadLatest).toHaveBeenCalledWith('session', 20);
  expect(indexedDB.databases).not.toHaveBeenCalled();
});

it('marks fresh profiles once without opening an IndexedDB database', async () => {
  const { initializeAgentHistory, loadAgentMessagesLatest } = await import('./agent-history');
  api.getMigrationStatus.mockResolvedValue(false);
  indexedDB.databases.mockResolvedValue([]);
  await Promise.all([initializeAgentHistory(), loadAgentMessagesLatest('session', 20)]);
  expect(api.completeMigration).toHaveBeenCalledOnce();
  expect(api.completeMigration.mock.invocationCallOrder[0]).toBeLessThan(api.loadLatest.mock.invocationCallOrder[0]);
  expect(indexedDB.open).not.toHaveBeenCalled();
  expect(indexedDB.deleteDatabase).not.toHaveBeenCalled();
});

it('retries initialization after failure before writing a delta', async () => {
  const { saveAgentMessagesDelta, clearAgentSession } = await import('./agent-history');
  api.getMigrationStatus.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(saveAgentMessagesDelta('session', [], new Set(['obsolete']))).rejects.toThrow('storage unavailable');
  expect(api.saveDelta).not.toHaveBeenCalled();
  await saveAgentMessagesDelta('session', [], new Set(['obsolete']));
  await clearAgentSession('session');
  expect(api.saveDelta).toHaveBeenCalledWith('session', [], ['obsolete']);
  expect(api.clearSession).toHaveBeenCalledWith('session');
});
