import { expect, it, vi } from 'vitest';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { CONSULTANT_ROLE, CONSULTATION_OP } from '@shared/agent-consultation';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import type { AgentQueueItem } from '@shared/types';
import { IPC } from '@shared/ipc-channels';
import { closeMetricsStore, getMetricsStore, initializeMetricsStore } from '../storage/metrics-store';
import { hasRegisteredTab } from '../ipc/main-frame';
import { registerConsultationIpc } from './consultation-ipc';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  getProject: vi.fn(),
  createRemoteBackend: vi.fn(),
}));

vi.mock('../ipc/main-frame', async importOriginal => ({
  ...await importOriginal<typeof import('../ipc/main-frame')>(),
  hasRegisteredTab: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/fixture/user-data', getVersion: () => '3.0.1' },
  ipcMain: { handle: mocks.handle, on: vi.fn() },
}));
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ get: mocks.getProject }),
}));
vi.mock('./consultation-store', () => ({
  consultationStore: { read: vi.fn(() => []), save: vi.fn(), remove: vi.fn() },
}));
vi.mock('../skills-projection', async importOriginal => ({
  ...await importOriginal<typeof import('../skills-projection')>(),
  projectSkillsLocal: vi.fn(),
}));
vi.mock('../mcp-projection', async importOriginal => ({
  ...await importOriginal<typeof import('../mcp-projection')>(),
  projectMcpLocal: vi.fn(),
}));
vi.mock(import('./remote'), async importOriginal => ({
  ...await importOriginal(),
  createRemoteBackend: mocks.createRemoteBackend,
}));

it('authorizes all consultation IPC requests against the owner tab before reading or dismissing', () => {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const event = {} as IpcMainInvokeEvent;
  const ipc = { handle: (channel: string, handler: Parameters<IpcMain['handle']>[1]) => { handlers.set(channel, handler); } };
  const consultations = { listForTab: vi.fn(() => []), ownersForProject: vi.fn(() => []), history: vi.fn(() => []), dismiss: vi.fn(() => true) };
  vi.mocked(hasRegisteredTab).mockImplementation((sender, tabId) => sender === event && tabId === 'owner');
  registerConsultationIpc(ipc, consultations);
  for (const channel of [IPC.CONSULTATION_LIST, IPC.CONSULTATION_HISTORY, IPC.CONSULTATION_DISMISS]) {
    expect(() => handlers.get(channel)!(event, 'another-window', 'consultation')).toThrow('another renderer');
  }
  expect(consultations.listForTab).not.toHaveBeenCalled();
  expect(consultations.history).not.toHaveBeenCalled();
  expect(consultations.dismiss).not.toHaveBeenCalled();

  expect(handlers.get(IPC.CONSULTATION_LIST)!(event, 'owner')).toEqual([]);
  expect(handlers.get(IPC.CONSULTATION_HISTORY)!(event, 'owner', 'consultation')).toEqual([]);
  expect(handlers.get(IPC.CONSULTATION_DISMISS)!(event, 'owner', 'consultation')).toBe(true);
  expect(consultations.listForTab).toHaveBeenCalledExactlyOnceWith('owner');
  expect(consultations.history).toHaveBeenCalledExactlyOnceWith('owner', 'consultation');
  expect(consultations.dismiss).toHaveBeenCalledExactlyOnceWith('owner', 'consultation');
});

it('wires the owner, ephemeral backend, timeline fold, internal sender and disconnect cleanup', async () => {
  const { initAgentManager, disposeAllAgents } = await import('./index');
  const { setMainWindow } = await import('../app-state');
  const { handleAppTool } = await import('./app-tool');
  const send = vi.fn();
  const contents = { mainFrame: {}, isDestroyed: () => false, send };
  const win = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const frame = { sender: contents, senderFrame: contents.mainFrame } as unknown as IpcMainInvokeEvent;
  setMainWindow(win);
  const tabId = 'tab-a';
  const sessionId = 'view-a';
  const projectId = 'project-a';
  const connection = { type: 'local' };
  const project = {
    id: projectId, cwd: '/project', name: 'Fixture', connection, parentProjectId: null,
    agentViews: { [sessionId]: { provider: 'codex', prefs: {} } },
    allowConsultation: true, allowedAgentProviders: ['codex', 'fake'],
  };
  const owner = { projectId, agentTabId: tabId, agentViewId: sessionId, provider: 'codex' } as const;
  mocks.getProject.mockImplementation(id => id === projectId ? project : null);
  vi.mocked(hasRegisteredTab).mockImplementation((event, tab) => event === frame && tab === tabId);
  let onQueue: (items: AgentQueueItem[]) => void;
  const ownerQuery = vi.fn(async function* (
    _input: unknown, _cwd: string, options: { onSubmitted(): void; clientMsgId: string },
  ) {
    options.onSubmitted();
    onQueue([{ clientMsgId: options.clientMsgId, state: 'running' }]);
    yield { type: 'status', payload: { state: 'idle' } };
    onQueue([]);
  });
  const ownerBackend = { query: ownerQuery, dispose: vi.fn() };
  const consultant = {
    getCapabilities: vi.fn(async () => ({ currentModel: 'confirmed' })),
    query: vi.fn(async function* () { yield { type: 'message', payload: { type: 'reply', msgId: 'raw-only', content: 'raw' } }; }),
    dispose: vi.fn(),
  };
  // The consultant yields a raw event, then waits for the submitted result.
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  consultant.query.mockImplementation(async function* () {
    yield { type: 'message', payload: { type: 'reply', msgId: 'raw-only', content: 'raw' } };
    await pending;
  });
  mocks.createRemoteBackend
    .mockImplementationOnce((...args) => { onQueue = args[8]; return ownerBackend; })
    .mockReturnValue(consultant);
  initAgentManager(() => win, () => false);

  function invoke(channel: string, ...args: unknown[]) {
    const [, handler] = mocks.handle.mock.calls.find(([registered]) => registered === channel)!;
    return handler(frame, ...args);
  }

  async function start() {
    const result = await handleAppTool(CONSULTATION_OP.CONSULT, { provider: 'fake', prompt: 'Review', model: 'confirmed' }, owner);
    expect(result).toMatchObject({ ok: true, data: { provider: 'fake', state: 'starting' } });
    const { consultationId } = result.data as { consultationId: string };
    await vi.waitFor(() => expect(invoke(IPC.CONSULTATION_LIST, tabId)).toContainEqual(expect.objectContaining({ consultationId, state: 'running' })));
    return consultationId;
  }

  const submit = (consultationId: string) => handleAppTool(CONSULTATION_OP.SUBMIT,
    { consultationId, content: 'Finding' }, { consultationId, projectId, provider: 'fake' });

  try {
    initializeMetricsStore(':memory:');
    await expect(invoke(IPC.AGENT_INIT, { tabId, sessionId, projectId, provider: owner.provider })).resolves.toBe(true);
    const first = await start();
    expect(mocks.createRemoteBackend.mock.calls[1]).toMatchObject([
      connection, undefined, 'fake', first, expect.any(Function), undefined, undefined, expect.any(Function),
      expect.any(Function), undefined, expect.any(Function), projectId, undefined,
      expect.objectContaining({ read: expect.any(Function) }), { consultationId: first, provider: 'fake' }, undefined,
    ]);
    expect(mocks.createRemoteBackend.mock.calls[1][13].read()).toMatchObject({
      role: CONSULTANT_ROLE, worktreePrefs: { model: 'confirmed' },
    });
    expect(consultant.getCapabilities).toHaveBeenCalledWith(project.cwd);
    expect(await submit(first)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(ownerQuery).toHaveBeenCalledTimes(1));
    expect(ownerQuery.mock.calls[0][0]).toMatchObject({
      inputMessage: { source: { kind: AGENT_INPUT_SOURCE.AGENT }, content: expect.stringContaining('Finding') },
    });
    expect(send).toHaveBeenCalledWith(IPC.AGENT_MESSAGE, tabId, expect.objectContaining({ type: 'fold_markdown', body: { content: 'Finding' } }));
    expect(send).not.toHaveBeenCalledWith(IPC.AGENT_MESSAGE, tabId, expect.objectContaining({ type: 'user' }));
    expect(send).toHaveBeenCalledWith(IPC.CONSULTATION_RAW_EVENT, tabId, expect.objectContaining({ consultationId: first }));

    const second = await start();
    const input = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'A new user topic' });
    if (!input.ok) throw new Error(input.error);
    await expect(invoke(IPC.AGENT_SEND, { tabId, inputMessage: input.message })).resolves.toEqual({ ok: true });
    expect(await submit(second)).toMatchObject({ ok: true });
    expect(invoke(IPC.CONSULTATION_LIST, tabId)).toContainEqual(expect.objectContaining({ consultationId: second, readyForReview: true }));
    expect(ownerQuery).toHaveBeenCalledTimes(2);
    finish();
    await vi.waitFor(() => {
      const metrics = getMetricsStore().snapshot({ range: 'All', connection: 'local', role: 'consultant', version: '3.0.1' });
      expect(metrics.latencyGroups).toMatchObject([{ provider: 'fake', model: 'confirmed', turns: 2, success: 1 }]);
      expect(metrics.lifecycleGroups[0].cold?.p50).toEqual(expect.any(Number));
    });

    const { DELEGATION } = await import('@shared/agent-delegation');
    expect(await invoke(DELEGATION.IPC.PREPARE_CLOSE, { tabIds: [tabId], disconnect: true })).toBe(true);
    expect(consultant.dispose).toHaveBeenCalledTimes(2);
    expect(invoke(IPC.CONSULTATION_LIST, tabId)).toEqual([]);
  } finally {
    finish();
    disposeAllAgents();
    closeMetricsStore();
    setMainWindow(null);
  }
});
