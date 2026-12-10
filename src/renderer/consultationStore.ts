import type { ConsultationApi, ConsultationRawEvent, ConsultationSnapshot } from '@shared/agent-consultation';
import { buildAgentMsg } from './agent-message-builder';
import type { AgentMsg } from './components/AgentMessage';

export function isConsultationActive(state: ConsultationSnapshot['state']) {
  return state === 'starting' || state === 'running';
}

export function consultationDismissAction(state: ConsultationSnapshot['state'], armedUntil: number, now: number) {
  return isConsultationActive(state) && now >= armedUntil ? 'arm' : 'dismiss';
}

function applyEvent(messages: Map<string, AgentMsg>, raw: ConsultationRawEvent, provider: string) {
  const { event, offset } = raw;
  const payload = event.payload as Record<string, unknown> | undefined;
  if (event.type === 'message' && typeof payload?.type === 'string') {
    const message = buildAgentMsg({ msgId: `consultation-${offset}`, ...payload }, provider);
    if (message) messages.set(message.id, message);
  } else if (event.type === 'stream' && typeof payload?.msgId === 'string' && typeof payload.content === 'string') {
    const id = payload.msgId;
    const previous = messages.get(id);
    if (payload.type === 'thinking') {
      const content = previous?.type === 'fold_text' ? previous.body?.content ?? '' : '';
      messages.set(id, {
        id, provider, timestamp: previous?.timestamp ?? Date.now(), type: 'fold_text',
        label: 'Thinking', body: { content: content + payload.content, tone: 'muted' }, streaming: true,
      });
    } else if (payload.type === 'text') {
      const content = previous?.type === 'reply' ? previous.content : '';
      messages.set(id, {
        id, provider, timestamp: previous?.timestamp ?? Date.now(), type: 'reply',
        content: content + payload.content, streaming: true,
      });
    }
  } else if (event.type === 'error' && typeof event.error === 'string') {
    const id = `consultation-${offset}`;
    messages.set(id, { id, provider, timestamp: Date.now(), type: 'error', content: event.error });
  } else if (event.type === 'status' && (payload?.state === 'idle' || payload?.state === 'done')) {
    for (const [id, message] of messages) {
      if ((message.type === 'reply' || message.type === 'fold_text') && message.streaming) {
        messages.set(id, { ...message, streaming: false });
      }
    }
  }
}

function createHistory(provider: string) {
  const buffered = new Map<number, ConsultationRawEvent>();
  const messages = new Map<string, AgentMsg>();
  let nextOffset = 0;
  return {
    add(events: readonly ConsultationRawEvent[]) {
      for (const event of events) {
        if (event.offset >= nextOffset) buffered.set(event.offset, event);
      }
      // History can overlap live delivery. Apply each chunk once, in order.
      let event = buffered.get(nextOffset);
      while (event) {
        applyEvent(messages, event, provider);
        buffered.delete(nextOffset++);
        event = buffered.get(nextOffset);
      }
    },
    messages: () => [...messages.values()],
  };
}

export function createConsultationStore(api: ConsultationApi, tabId: string, notify: () => void) {
  const snapshots = new Map<string, ConsultationSnapshot>();
  const histories = new Map<string, ReturnType<typeof createHistory>>();
  const updatedDuringList = new Set<string>();
  let listing = true;
  let disposed = false;
  let listError: string | undefined;

  function update(snapshot: ConsultationSnapshot) {
    const id = snapshot.consultationId;
    if (snapshot.dismissed) {
      snapshots.delete(id);
      histories.delete(id);
    } else {
      snapshots.set(id, snapshot);
      if (!histories.has(id)) histories.set(id, createHistory(snapshot.provider));
    }
  }

  const offUpdate = api.onUpdate((owner, snapshot) => {
    if (owner !== tabId || snapshot.ownerTabId !== tabId) return;
    if (listing) updatedDuringList.add(snapshot.consultationId);
    update(snapshot);
    notify();
  });
  const offRaw = api.onRawEvent((owner, event) => {
    if (owner !== tabId) return;
    const history = histories.get(event.consultationId);
    if (!history) return;
    history.add([event]);
    notify();
  });
  void api.list(tabId).then(rows => {
    if (disposed) return;
    for (const snapshot of rows) {
      if (snapshot.ownerTabId === tabId && !updatedDuringList.has(snapshot.consultationId)) update(snapshot);
    }
  }).catch(() => {
    if (!disposed) listError = 'Could not load consultations.';
  }).finally(() => {
    listing = false;
    updatedDuringList.clear();
    if (!disposed) notify();
  });

  return {
    rows: () => [...snapshots.values()],
    listError: () => listError,
    messages: (id: string) => histories.get(id)?.messages() ?? [],
    async loadHistory(id: string) {
      const history = histories.get(id);
      if (!history) return;
      const events = await api.getHistory(tabId, id);
      if (histories.get(id) !== history) return;
      history.add(events);
      notify();
    },
    async dismiss(id: string) {
      const snapshot = snapshots.get(id);
      if (!snapshot) return;
      if (!await api.dismiss(tabId, id)) {
        if (snapshots.has(id)) throw new Error('Could not dismiss consultation.');
        return;
      }
      if (disposed) return;
      if (listing) updatedDuringList.add(id);
      update({ ...snapshot, dismissed: true });
      notify();
    },
    dispose() {
      disposed = true;
      offUpdate();
      offRaw();
      snapshots.clear();
      histories.clear();
      updatedDuringList.clear();
    },
  };
}

export type ConsultationStore = ReturnType<typeof createConsultationStore>;
