import { NOTES_TOOL } from '@shared/markdown-note';
import { describe, expect, it, vi } from 'vitest';
import { consultationFoldLabel, CONSULTATION_TOOL, isConsultationFoldLabel } from '@shared/agent-consultation';
import type { WorktreePrefs } from '@shared/worktree-agent-prefs';
import type { AgentProvider, AppSettings } from '@shared/types';
import type { AppToolContext } from './app-tool';
import { createConsultationManager } from './consultation';
import type { ConsultationRecord } from './consultation-store';
import { SUBMISSION_ERROR, submissionFailed } from '@shared/agent-submission';
import type { AgentEvent } from './types';

const caller = { projectId: 'project-a', agentTabId: 'tab-a', agentViewId: 'view-a', provider: 'codex' } as const;
const secondCaller = { projectId: 'project-a', agentTabId: 'tab-b', agentViewId: 'view-b', provider: 'codex' } as const;
const thirdCaller = { projectId: 'project-b', agentTabId: 'tab-c', agentViewId: 'view-c', provider: 'codex' } as const;
const consultantContext = (id: string) => ({ projectId: caller.projectId, provider: 'claude', consultationId: id } as const);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function fixture(allowed?: AgentProvider[], overrides?: Partial<Parameters<typeof createConsultationManager>[0]>) {
  let providers = allowed;
  const defaults: AppSettings['agentProfiles'] = [{ id: 'review', name: 'Review', provider: 'claude', model: 'configured', effort: 'high', worker: false, consultant: true }];
  const sessions: ReturnType<typeof fakeSession>[] = [];
  const wake = vi.fn<Parameters<typeof createConsultationManager>[0]['wake']>(async (_snapshot, _content, beforeExecute, received, settled) => {
    if (!beforeExecute()) return submissionFailed(SUBMISSION_ERROR.NOT_SENT, 'Deferred');
    received('receipt-id');
    settled();
    return { ok: true };
  });
  const init = vi.fn<() => Promise<{ currentModel?: string; authRequired?: boolean }>>().mockResolvedValue({ currentModel: 'confirmed' });

  function fakeSession() {
    let finish: (() => void) | undefined;
    const query = vi.fn(async function* (_prompt: string): AsyncIterable<AgentEvent> {
      const pending = new Promise<void>(resolve => { finish = resolve; });
      yield { type: 'message', payload: { type: 'reply', msgId: 'reply', content: 'Unsubmitted text' } };
      await pending;
      yield { type: 'status', payload: { state: 'idle' } };
    });
    return {
      initialize: init, query,
      end: () => finish?.(),
      stop: vi.fn(async () => { finish?.(); }),
      hibernate: vi.fn(),
      dispose: vi.fn(() => { finish?.(); }),
    };
  }

  const create = vi.fn<Parameters<typeof createConsultationManager>[0]['create']>((_owner, _provider, _id, _prefs, sinks) => {
    sinks.phase('checking-auth');
    const session = fakeSession();
    sessions.push(session);
    return session;
  });
  const deps = {
    owner: (ctx: AppToolContext) => {
      const match = [caller, secondCaller, thirdCaller].find(view =>
        view.agentTabId === ctx.agentTabId && view.agentViewId === ctx.agentViewId
        && view.projectId === ctx.projectId && view.provider === ctx.provider);
      if (match) return { tabId: match.agentTabId, sessionId: match.agentViewId, projectId: match.projectId, provider: match.provider };
    },
    providers: () => providers,
    profiles: () => defaults,
    create, init, wake, update: vi.fn(), raw: vi.fn(), fold: vi.fn(), report: vi.fn(),
    canDeliver: vi.fn(() => true), deliveryChanged: vi.fn(),
  };
  const manager = createConsultationManager({ ...deps, ...overrides });

  function start(extra = {}, ctx: AppToolContext = caller) {
    return manager.consult({ provider: 'claude', prompt: 'Review the diff', ...extra }, ctx).consultationId;
  }

  async function running(id: string, ctx: typeof caller | typeof secondCaller | typeof thirdCaller = caller) {
    await vi.waitFor(() => expect(manager.get({ consultationId: id }, ctx)?.state).toBe('running'));
    await vi.waitFor(() => expect(manager.history(ctx.agentTabId, id)).toHaveLength(2));
  }

  return {
    ...deps, manager, sessions, start, running,
    setProviders(value: AgentProvider[]) { providers = value; },
  };
}

describe('consultation manager', () => {
  it('hibernates only after the completed turn drains and wakes the same session on follow-up', async () => {
    let fireIdle: (() => void) | undefined;
    const setTimer = vi.fn((callback: () => void, _ms: number) => {
      fireIdle = callback;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    });
    const f = fixture(['claude'], { timer: { setTimer, clearTimer: vi.fn() } });
    const id = f.start();
    await f.running(id);
    f.canDeliver.mockReturnValue(false);
    f.manager.submit({ consultationId: id, content: 'Reviewed' }, consultantContext(id));
    expect(setTimer).not.toHaveBeenCalled();
    f.sessions[0].end();
    await vi.waitFor(() => expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 300_000));
    fireIdle?.();
    expect(f.sessions[0].hibernate).toHaveBeenCalledOnce();
    expect(f.manager.get({ consultationId: id }, caller)).toMatchObject({ state: 'completed', hibernated: true, waitingForDelivery: true });
    expect(f.manager.history(caller.agentTabId, id).length).toBeGreaterThan(0);
    f.canDeliver.mockReturnValue(true);
    f.manager.syncIdle(caller.agentTabId);
    expect(f.fold).toHaveBeenCalledTimes(1);
    f.manager.consult({ consultationId: id, prompt: 'Follow up' }, caller);
    await vi.waitFor(() => expect(f.sessions[0].query).toHaveBeenCalledTimes(2));
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.manager.get({ consultationId: id }, caller)?.hibernated).toBeUndefined();
    f.manager.dispose();
  });

  it('restores only the saved owner, normalizes interrupted states, and fails closed before querying when resume fails', async () => {
    const records = new Map<string, import('./consultation-store').ConsultationRecord>();
    const store = {
      save: vi.fn(record => records.set(record.snapshot.consultationId, structuredClone({
        snapshot: record.snapshot, history: record.history, prefs: record.prefs,
      }))),
      read: vi.fn((projectId, viewId) => [...records.values()].filter(({ snapshot }) =>
        snapshot.projectId === projectId && (viewId === undefined || snapshot.ownerAgentViewId === viewId))),
      remove: vi.fn((_projectId, id) => { records.delete(id); }),
    };
    const before = fixture(['claude'], { store });
    const running = before.start({ model: 'saved', effort: 'high' });
    await before.running(running);
    const starting = before.start();
    before.manager.closeTab(caller.agentTabId);
    expect(records.size).toBe(2);

    const rebound = { ...caller, agentTabId: 'tab-new' } as const;
    const owner = (ctx: AppToolContext) => ctx.agentTabId === rebound.agentTabId && ctx.agentViewId === rebound.agentViewId
      ? { tabId: rebound.agentTabId, sessionId: rebound.agentViewId, projectId: rebound.projectId, provider: rebound.provider }
      : undefined;
    const clearContext = vi.fn().mockResolvedValue(undefined);
    const after = fixture(['claude'], { store, owner, clearContext });
    after.manager.attach({ ...owner(rebound)!, sessionId: secondCaller.agentViewId });
    expect(after.manager.listForTab(rebound.agentTabId)).toEqual([]);
    after.manager.attach(owner(rebound)!);
    expect(after.create).not.toHaveBeenCalled();
    expect(after.manager.get({ consultationId: running }, rebound)).toMatchObject({ state: 'idle', hibernated: true, ownerTabId: 'tab-new' });
    expect(after.manager.get({ consultationId: starting }, rebound)).toMatchObject({ state: 'failed' });
    expect(after.manager.history(rebound.agentTabId, running)).toHaveLength(2);
    after.init.mockRejectedValueOnce(new Error('Original provider session missing'));
    after.manager.consult({ consultationId: running, prompt: 'Follow up' }, rebound);
    await vi.waitFor(() => expect(after.manager.get({ consultationId: running }, rebound)).toMatchObject({
      state: 'failed', error: 'Original provider session missing',
    }));
    expect(after.create).toHaveBeenCalledWith(owner(rebound), 'claude', running, { model: 'saved', effort: 'high' }, expect.anything(), true);
    expect(after.sessions[0].query).not.toHaveBeenCalled();
    expect(after.manager.dismiss(rebound.agentTabId, running)).toBe(true);
    expect(records.has(running)).toBe(false);
    await after.manager.removeSaved(rebound.projectId, rebound.agentViewId);
    expect(records.size).toBe(0);
    expect(clearContext).toHaveBeenCalledTimes(2);
  });

  it('discovers and dispatches eligible named profiles and rejects profile changes on follow-up', async () => {
    const f = fixture(['claude']);
    expect(f.manager.list(caller).profiles).toEqual([
      { name: 'Review', provider: 'claude', model: 'configured', effort: 'high' },
    ]);
    expect(() => f.manager.consult({ profile: 'missing', prompt: 'Review' }, caller)).toThrow('Unknown agent profile');
    expect(() => f.manager.consult({ profile: 'Review', provider: 'codex', prompt: 'Review' }, caller)).toThrow('provider does not match');
    const result = f.manager.consult({ profile: ' review ', prompt: 'Review', model: 'override' }, caller);
    await vi.waitFor(() => expect(f.create).toHaveBeenCalledWith(expect.anything(), 'claude', result.consultationId, { model: 'override' }, expect.anything(), undefined));
    expect(() => f.manager.consult({ consultationId: result.consultationId, profile: 'Review', prompt: 'Again' }, caller)).toThrow('only supported when starting');
    f.manager.closeTab(caller.agentTabId);
  });

  it('derives identity from the bound caller and fails closed on missing or empty project access', () => {
    const f = fixture();
    expect(f.manager.list(caller)).toEqual({ enabled: false, callerProvider: 'codex', providers: [], profiles: [], activeConsultations: [] });
    expect(() => f.start({ projectId: 'project-b', agentViewId: 'other' })).toThrow('Project Edit');
    f.setProviders([]);
    expect(() => f.start()).toThrow('Project Edit');
    expect(() => f.manager.list({ ...caller, provider: 'claude' })).toThrow('trusted Agent View binding');
    expect(() => f.manager.list({ ...caller, isActive: () => false })).toThrow('trusted Agent View binding');
    expect(f.create).not.toHaveBeenCalled();
    f.setProviders(['claude']);
    expect(f.manager.list(caller)).toMatchObject({
      enabled: true, providers: [{ provider: 'claude', defaultModel: 'configured', defaultEffort: 'high' }],
    });
  });

  it.each([
    [{}, { model: 'configured', effort: 'high' }],
    [{ model: 'custom' }, { model: 'custom' }],
    [{ model: ' ', effort: '' }, {}],
    [{ effort: 'max' }, { model: 'configured', effort: 'max' }],
    [{ model: 'custom', effort: 'max' }, { model: 'custom', effort: 'max' }],
  ])('resolves preference overrides %j', async (args, prefs: WorktreePrefs) => {
    const f = fixture(['claude']);
    const id = f.start(args);
    expect(f.manager.get({}, caller)).toMatchObject({ consultationId: id, state: 'starting' });
    await f.running(id);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: caller.projectId }), 'claude', id, prefs, expect.anything(), undefined);
    expect(f.manager.get({}, caller)?.requestedModel).toBe(prefs.model);
    expect(f.sessions[0].query).toHaveBeenCalledWith(expect.stringContaining(`Consultation ID: ${id}\n`), undefined);
    expect(f.sessions[0].query).toHaveBeenCalledWith(expect.stringContaining(CONSULTATION_TOOL.SUBMIT), undefined);
    expect(f.sessions[0].query).toHaveBeenCalledWith(expect.stringContaining(`${NOTES_TOOL.LIST} and ${NOTES_TOOL.GET}`), undefined);
    f.manager.dispose();
  });

  it('accepts one authoritative submission, persists a fold through the owner sink and auto-wakes the same topic', async () => {
    const f = fixture(['claude']);
    const id = f.start();
    await f.running(id);
    expect(() => f.manager.submit({ consultationId: id, content: 'Spoofed' }, caller)).toThrow('consultation_not_found');
    expect(() => f.manager.submit({ consultationId: id, content: 'Spoofed' }, { ...consultantContext(id), isActive: () => false })).toThrow('consultation_not_found');
    expect(() => f.manager.get({ consultationId: id }, secondCaller)).toThrow('consultation_not_found');
    expect(f.manager.submit({ consultationId: id, content: 'Confirmed finding' }, consultantContext(id))).toEqual({ consultationId: id, state: 'completed' });
    expect(() => f.manager.submit({ consultationId: id, content: 'Duplicate' }, consultantContext(id))).toThrow('consultation_not_running');
    expect(f.fold).toHaveBeenCalledExactlyOnceWith(caller.agentTabId, {
      type: 'fold_markdown', msgId: expect.any(String), label: 'Consult (Claude)', subtitle: expect.stringMatching(/^confirmed · \d+\.\ds — Confirmed finding$/),
      body: { content: 'Confirmed finding' },
    });
    expect(f.wake).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ consultationId: id }), expect.stringContaining('Confirmed finding'), expect.any(Function), expect.any(Function), expect.any(Function));
    expect(f.manager.list(caller).activeConsultations[0]).toMatchObject({ state: 'completed', confirmedModel: 'confirmed', readyForReview: false });
    expect(f.manager.dismiss(secondCaller.agentTabId, id)).toBe(false);
    expect(f.manager.dismiss(caller.agentTabId, id)).toBe(true);
    expect(f.sessions[0].dispose).toHaveBeenCalledTimes(1);
    expect(f.manager.listForTab(caller.agentTabId)).toEqual([]);
    expect(f.manager.history(caller.agentTabId, id)).toEqual([]);
    expect(f.manager.get({}, caller)).toMatchObject({ dismissed: true, state: 'completed', conclusion: 'Confirmed finding' });
    expect(f.manager.get({ consultationId: id }, caller)?.conclusion).toBe('Confirmed finding');
    expect(() => f.start({ consultationId: id })).toThrow('consultation_closed');
  });

  it('waits for owner idle and delivers two settlements in FIFO order', async () => {
    const f = fixture(['claude']);
    const id = f.start();
    await f.running(id);
    const second = f.start();
    await f.running(second);
    f.canDeliver.mockReturnValue(false);
    f.manager.submit({ consultationId: id, content: 'Review later' }, consultantContext(id));
    f.manager.submit({ consultationId: second, content: 'Review second' }, consultantContext(second));
    f.sessions[0].end();
    await vi.waitFor(() => expect(f.manager.get({ consultationId: id }, caller)).toMatchObject({ waitingForDelivery: true }));
    expect(() => f.start({ consultationId: id })).toThrow('busy');
    expect(f.fold).not.toHaveBeenCalled();
    expect(f.wake).not.toHaveBeenCalled();
    let settleFirst!: () => void;
    f.wake.mockImplementationOnce(async (_snapshot, _content, beforeExecute, received, settled) => {
      expect(beforeExecute()).toBe(true);
      received('first');
      settleFirst = settled;
      return { ok: true };
    });
    f.canDeliver.mockReturnValue(true);
    f.manager.syncIdle(caller.agentTabId);
    await Promise.resolve();
    f.manager.syncIdle(caller.agentTabId);
    expect(f.wake).toHaveBeenCalledTimes(1);
    settleFirst();
    await vi.waitFor(() => expect(f.fold.mock.calls.map(([, message]) => message.body.content)).toEqual(['Review later', 'Review second']));
    f.manager.dispose();
  });

  it('checks again before dispatching an internal wake queued behind owner preparation', async () => {
    const f = fixture(['claude']);
    const { promise, resolve } = deferred<void>();
    f.wake.mockImplementationOnce(async (_snapshot, _content, stillCurrent) => {
      await promise;
      expect(stillCurrent()).toBe(false);
      return submissionFailed(SUBMISSION_ERROR.NOT_SENT, 'Deferred');
    });
    const id = f.start();
    await f.running(id);
    f.manager.submit({ consultationId: id, content: 'Review later' }, consultantContext(id));
    expect(f.wake).toHaveBeenCalledTimes(1);
    f.canDeliver.mockReturnValue(false);
    resolve();
    await promise;
    expect(f.manager.get({}, caller)?.waitingForDelivery).toBe(true);
    expect(f.fold).not.toHaveBeenCalled();
    f.canDeliver.mockReturnValue(true);
    f.manager.syncIdle(caller.agentTabId);
    await vi.waitFor(() => expect(f.fold).toHaveBeenCalledTimes(1));
    f.manager.dispose();
  });

  it.each([false, true])('enforces the dismiss cutoff (admitted = %s)', async admitted => {
    const f = fixture(['claude']);
    const gate = deferred<void>();
    f.wake.mockImplementationOnce(async (_snapshot, _content, beforeExecute, received, settled) => {
      if (admitted) expect(beforeExecute()).toBe(true);
      await gate.promise;
      if (!admitted && !beforeExecute()) return submissionFailed(SUBMISSION_ERROR.NOT_SENT, 'Dismissed');
      received('once');
      received('once');
      settled();
      return { ok: true };
    });
    const id = f.start();
    await f.running(id);
    f.manager.submit({ consultationId: id, content: 'Readable after dismiss' }, consultantContext(id));
    expect(f.manager.dismiss(caller.agentTabId, id)).toBe(true);
    expect(f.manager.hasPending(caller.agentTabId)).toBe(admitted);
    gate.resolve();
    await vi.waitFor(() => expect(f.manager.hasPending(caller.agentTabId)).toBe(false));
    expect(f.fold).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(f.manager.listForTab(caller.agentTabId)).toEqual([]);
    expect(f.manager.get({ consultationId: id }, caller)?.conclusion).toBe('Readable after dismiss');
    f.manager.dispose();
  });

  it.each([SUBMISSION_ERROR.NOT_SENT, SUBMISSION_ERROR.TIMEOUT, SUBMISSION_ERROR.UNCONFIRMED])(
    'retains manual review without auto-resending after %s', async code => {
      const f = fixture(['claude']);
      let lateReceipt!: (id: string) => void;
      f.wake.mockImplementationOnce(async (_snapshot, _content, beforeExecute, received, settled) => {
        if (code !== SUBMISSION_ERROR.NOT_SENT) expect(beforeExecute()).toBe(true);
        lateReceipt = received;
        settled();
        return submissionFailed(code, 'Sender failure');
      });
      const id = f.start();
      await f.running(id);
      f.manager.submit({ consultationId: id, content: 'Review' }, consultantContext(id));
      await vi.waitFor(() => expect(f.manager.get({}, caller)?.readyForReview).toBe(true));
      f.manager.syncIdle(caller.agentTabId);
      expect(f.wake).toHaveBeenCalledTimes(1);
      expect(f.fold).not.toHaveBeenCalled();
      if (code === SUBMISSION_ERROR.TIMEOUT) {
        lateReceipt('late');
        lateReceipt('late');
        expect(f.fold).toHaveBeenCalledTimes(1);
        expect(f.manager.get({}, caller)?.readyForReview).toBe(false);
      }
      f.manager.closeTab(caller.agentTabId);
      lateReceipt('stale');
      expect(f.fold).toHaveBeenCalledTimes(code === SUBMISSION_ERROR.TIMEOUT ? 1 : 0);
    },
  );

  it('reattaches only explicit unsent settlements in sequence order', async () => {
    const records = new Map<string, ConsultationRecord>();
    const store = {
      read: () => [...records.values()].reverse().map(record => structuredClone(record)),
      save: (record: ConsultationRecord) => {
        const { snapshot, history, prefs, delivery } = record;
        records.set(snapshot.consultationId, structuredClone({ snapshot, history, prefs, delivery }));
      },
      remove: (_projectId: string, id: string) => { records.delete(id); },
    };
    const first = fixture(['claude'], { store });
    const ids = [first.start(), first.start(), first.start(), first.start()];
    for (const id of ids) await first.running(id);
    first.wake.mockImplementationOnce(async () => new Promise(() => {}));
    first.manager.submit({ consultationId: ids[0], content: 'Interrupted' }, consultantContext(ids[0]));
    first.canDeliver.mockReturnValue(false);
    for (const [index, id] of ids.slice(1).entries()) {
      first.manager.submit({ consultationId: id, content: `Result ${index}` }, consultantContext(id));
    }
    first.manager.dispose();
    records.get(ids[3])!.delivery = undefined;
    const restart = fixture(['claude'], { store });
    const view = { projectId: caller.projectId, sessionId: caller.agentViewId, provider: caller.provider, tabId: 'new-tab' };
    restart.manager.attach(view);
    const rows = restart.manager.listForTab(view.tabId);
    expect(rows.find(row => row.consultationId === ids[0])).toMatchObject({ hibernated: true, readyForReview: true });
    expect(rows.find(row => row.consultationId === ids[1])).toMatchObject({ hibernated: true, waitingForDelivery: true });
    restart.manager.syncIdle(view.tabId);
    await vi.waitFor(() => expect(restart.fold.mock.calls.map(([, message]) => message.body.content)).toEqual(['Result 0', 'Result 1']));
    expect(records.get(ids[1])?.delivery).toBeUndefined();
    expect(restart.wake).toHaveBeenCalledTimes(2);
    restart.manager.dispose();
  });

  it('interrupts a running turn without disposing it and reuses the session on follow-up', async () => {
    const f = fixture(['claude']);
    const id = f.start();
    expect(() => f.start({ consultationId: id })).toThrow('busy');
    await f.running(id);
    await expect(f.manager.stop({ consultationId: id }, secondCaller)).rejects.toThrow('consultation_not_found');
    await expect(f.manager.stop({ consultationId: id }, caller)).resolves.toEqual({ status: 'interrupt_requested' });
    expect(f.manager.get({}, caller)?.state).toBe('idle');
    await expect(f.manager.stop({ consultationId: id }, caller)).resolves.toEqual({ status: 'not_running' });
    expect(f.sessions[0].stop).toHaveBeenCalledTimes(1);
    expect(f.sessions[0].dispose).not.toHaveBeenCalled();
    expect(f.wake).not.toHaveBeenCalled();
    f.setProviders([]);
    expect(() => f.start({ consultationId: id })).toThrow('Project Edit');
    f.setProviders(['claude']);
    await vi.waitFor(() => expect(f.manager.consult({ consultationId: id, prompt: 'Follow up' }, caller)).toEqual({ consultationId: id, state: 'running' }));
    await vi.waitFor(() => expect(f.sessions[0].query).toHaveBeenCalledTimes(2));
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.sessions[0].query).toHaveBeenLastCalledWith(expect.stringContaining('Follow up'), undefined);
    expect(f.manager.dismiss(caller.agentTabId, id)).toBe(true);
    expect(f.sessions[0].dispose).toHaveBeenCalledTimes(1);
    expect(f.manager.get({}, caller)).toBeNull();
  });

  it('keeps an unsubmitted reply inspectable and sends a no-submit notice', async () => {
    const f = fixture(['claude']);
    const id = f.start();
    await f.running(id);
    f.sessions[0].end();
    await vi.waitFor(() => expect(f.manager.get({}, caller)).toMatchObject({ state: 'idle', error: expect.stringContaining('without submitting') }));
    expect(f.manager.get({}, caller)?.conclusion).toBeUndefined();
    expect(f.manager.history(secondCaller.agentTabId, id)).toEqual([]);
    expect(f.manager.history(caller.agentTabId, id)).toContainEqual(expect.objectContaining({
      consultationId: id, event: { type: 'message', payload: { type: 'reply', msgId: 'reply', content: 'Unsubmitted text' } },
    }));
    expect(f.raw).toHaveBeenLastCalledWith(caller.agentTabId, expect.objectContaining({ consultationId: id }));
    expect(f.fold).not.toHaveBeenCalled();
    expect(f.wake).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.stringContaining('without submitting'), expect.any(Function), expect.any(Function), expect.any(Function));
    f.manager.dispose();
  });

  it.each(['auth_required', 'invalid effort', 'connector failed'])('reports startup failure %s', async reason => {
    const f = fixture(['claude']);
    if (reason === 'auth_required') f.init.mockResolvedValueOnce({ authRequired: true });
    else f.init.mockRejectedValueOnce(new Error(reason));
    const id = f.start();
    await vi.waitFor(() => expect(f.manager.get({ consultationId: id }, caller)).toMatchObject({ state: 'failed', error: expect.stringContaining(reason) }));
    expect(f.sessions[0].query).not.toHaveBeenCalled();
    expect(f.sessions[0].dispose).toHaveBeenCalledTimes(1);
    expect(f.fold).toHaveBeenCalledExactlyOnceWith(caller.agentTabId, expect.objectContaining({ type: 'fold_markdown', body: { content: expect.stringContaining(reason) } }));
    expect(f.wake).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.stringContaining(reason), expect.any(Function), expect.any(Function), expect.any(Function));
    expect(f.manager.listForTab(caller.agentTabId)).toHaveLength(1);
  });

  it('closes a lost consultant transport instead of following up in a fresh session', async () => {
    const f = fixture(['claude']);
    const id = f.start();
    await f.running(id);
    f.manager.submit({ consultationId: id, content: 'Keep this conclusion' }, consultantContext(id));
    f.create.mock.calls[0][4].disconnected('Consultation connection lost');
    expect(f.sessions[0].dispose).toHaveBeenCalledTimes(1);
    expect(f.manager.get({}, caller)).toMatchObject({
      state: 'failed', error: 'Consultation connection lost', conclusion: 'Keep this conclusion',
    });
    expect(() => f.start({ consultationId: id })).toThrow('consultation_closed');
    expect(f.wake).toHaveBeenCalledTimes(1);
  });

  it('disposes only matching sessions on View close and project disconnect, including pending initialization', async () => {
    const f = fixture(['claude']);
    const { promise, resolve } = deferred<{ currentModel: string }>();
    f.init.mockReturnValueOnce(promise);
    const starting = f.start();
    const live = f.start({}, secondCaller);
    const otherProject = f.start({}, thirdCaller);
    await f.running(live, secondCaller);
    await f.running(otherProject, thirdCaller);
    f.manager.closeTab(caller.agentTabId);
    expect(f.sessions[0].dispose).toHaveBeenCalledTimes(1);
    expect(f.sessions[1].dispose).not.toHaveBeenCalled();
    expect(() => f.manager.get({ consultationId: starting }, caller)).toThrow('consultation_not_found');
    resolve({ currentModel: 'late model' });
    f.manager.closeProject(caller.projectId);
    expect(f.sessions[1].dispose).toHaveBeenCalledTimes(1);
    expect(f.sessions[2].dispose).not.toHaveBeenCalled();
    expect(f.manager.listForTab(secondCaller.agentTabId)).toEqual([]);
    expect(f.manager.listForTab(thirdCaller.agentTabId)).toHaveLength(1);
    await promise;
    expect(f.sessions[0].query).not.toHaveBeenCalled();
    expect(f.wake).not.toHaveBeenCalled();
    f.manager.dispose();
  });
});
it('recognizes current and persisted legacy consultation folds', () => {
  expect(consultationFoldLabel('codex')).toBe('Consult (Codex)');
  expect(isConsultationFoldLabel('Consult (Codex)')).toBe(true);
  expect(isConsultationFoldLabel('Consult')).toBe(true);
  expect(isConsultationFoldLabel('Consult ()')).toBe(false);
  expect(isConsultationFoldLabel('Worker (Consult)')).toBe(false);
});
