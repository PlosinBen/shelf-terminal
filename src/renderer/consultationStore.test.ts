import { describe, expect, it, vi } from 'vitest';
import type { ConsultationApi, ConsultationRawEvent, ConsultationSnapshot } from '@shared/agent-consultation';
import { consultationDismissAction, createConsultationStore } from './consultationStore';

const row: ConsultationSnapshot = {
  consultationId: 'consultation', ownerTabId: 'owner', ownerAgentViewId: 'view', projectId: 'project',
  provider: 'fake', state: 'running', startedAt: 0, dismissed: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  let update!: Parameters<ConsultationApi['onUpdate']>[0];
  let raw!: Parameters<ConsultationApi['onRawEvent']>[0];
  const list = deferred<ConsultationSnapshot[]>();
  const history = deferred<ConsultationRawEvent[]>();
  const offUpdate = vi.fn();
  const offRaw = vi.fn();
  const api: ConsultationApi = {
    owners: vi.fn(async () => []),
    list: () => list.promise,
    getHistory: () => history.promise,
    dismiss: vi.fn(async () => true),
    onUpdate: callback => { update = callback; return offUpdate; },
    onRawEvent: callback => { raw = callback; return offRaw; },
  };
  const notify = vi.fn();
  const store = createConsultationStore(api, 'owner', notify);
  return { store, api, notify, update, raw, list, history, offUpdate, offRaw };
}

const rawEvent = (offset: number, event: ConsultationRawEvent['event']): ConsultationRawEvent => ({
  consultationId: row.consultationId, offset, event,
});

describe('consultation store', () => {
  it('hydrates rows without replacing newer state or restoring a dismissed row', async () => {
    const f = fixture();
    f.update('other', { ...row, consultationId: 'other' });
    f.update('owner', { ...row, state: 'completed' });
    f.update('owner', { ...row, consultationId: 'dismissed', dismissed: true });
    f.list.resolve([row, { ...row, consultationId: 'dismissed' }, { ...row, consultationId: 'hydrated' }]);
    await vi.waitFor(() => expect(f.store.rows()).toEqual([
      { ...row, state: 'completed' }, { ...row, consultationId: 'hydrated' },
    ]));
    await f.store.dismiss(row.consultationId);
    expect(f.api.dismiss).toHaveBeenCalledExactlyOnceWith('owner', row.consultationId);
    expect(f.store.rows()).toEqual([{ ...row, consultationId: 'hydrated' }]);
    f.store.dispose();
    expect(f.store.rows()).toEqual([]);
    expect(f.offUpdate).toHaveBeenCalledOnce();
    expect(f.offRaw).toHaveBeenCalledOnce();
  });

  it('merges replay and live chunks once, finalizes a reply and ignores permission events', async () => {
    const f = fixture();
    const id = row.consultationId;
    f.update('owner', row);
    const loading = f.store.loadHistory(id);
    const chunk = (offset: number, content: string) => rawEvent(offset, {
      type: 'stream', payload: { type: 'text', msgId: 'reply-id', content },
    });
    f.raw('other', chunk(0, 'Wrong pane'));
    f.raw('owner', chunk(1, ' world'));
    f.history.resolve([chunk(0, 'Hello'), chunk(1, ' world')]);
    await loading;
    expect(f.store.messages(id)).toMatchObject([{ type: 'reply', content: 'Hello world', streaming: true }]);
    f.raw('owner', rawEvent(2, { type: 'permission_request', toolName: 'example' }));
    f.raw('owner', rawEvent(3, { type: 'message', payload: { type: 'reply', msgId: 'reply-id', content: 'Hello world!' } }));
    expect(f.store.messages(id)).toMatchObject([{ type: 'reply', content: 'Hello world!' }]);
    expect(f.store.messages(id)[0]).not.toHaveProperty('streaming');
    f.update('owner', { ...row, dismissed: true });
    expect(f.store.messages(id)).toEqual([]);
    f.store.dispose();
  });

  it('drops a history response arriving after teardown', async () => {
    const f = fixture();
    f.update('owner', row);
    const loading = f.store.loadHistory(row.consultationId);
    f.store.dispose();
    f.notify.mockClear();
    f.history.resolve([rawEvent(0, { type: 'message', payload: { type: 'reply', content: 'Late' } })]);
    f.list.resolve([row]);
    await loading;
    expect(f.store.messages(row.consultationId)).toEqual([]);
    expect(f.store.rows()).toEqual([]);
    expect(f.notify).not.toHaveBeenCalled();
  });
});

describe('inline consultation dismissal', () => {
  it.each(['starting', 'running'] as const)('requires a second click before expiry while %s', state => {
    expect(consultationDismissAction(state, 0, 1_000)).toBe('arm');
    expect(consultationDismissAction(state, 4_000, 3_999)).toBe('dismiss');
    expect(consultationDismissAction(state, 4_000, 4_000)).toBe('arm');
  });

  it.each(['idle', 'completed', 'failed'] as const)('dismisses immediately when %s', state => {
    expect(consultationDismissAction(state, 0, 1_000)).toBe('dismiss');
  });
});
