import { NOTES_TOOL } from '@shared/markdown-note';
import { beginLifecycle, beginTurn } from './performance-metrics';
import type { MetricsIdentity, TurnMetric } from '../storage/metrics-store';
import { discoverAgentProfiles, selectAgentProfile } from '@shared/agent-profiles';
import { isAgentProvider } from '@shared/agent-providers';
import { randomUUID } from 'node:crypto';
import { consultationFoldLabel, CONSULTATION_TOOL, type ConsultationRawEvent, type ConsultationSnapshot } from '@shared/agent-consultation';
import { firstNonEmptyLine } from '@shared/first-non-empty-line';
import { WORK_INTERRUPT } from '@shared/agent-queue-cancel';
import { isSubmissionUncertain, SUBMISSION_ERROR, type SubmissionResult } from '@shared/agent-submission';
import type { AgentMessage, AgentProvider, AppSettings } from '@shared/types';
import type { WorktreePrefs } from '@shared/worktree-agent-prefs';
import type { AppToolContext } from './app-tool';
import type { AgentEvent } from './types';
import { createIdleTracker, type IdleTrackerDeps } from './idle-tracker';
import type { consultationStore, ConsultationDelivery, ConsultationRecord } from './consultation-store';

export interface ConsultationOwner {
  tabId: string;
  sessionId: string;
  projectId: string;
  provider: AgentProvider;
}

interface Consultant {
  metrics?: MetricsIdentity;
  wake?(): Promise<void>;
  initialize(): Promise<{ currentModel?: string; currentEffort?: string; authRequired?: boolean }>;
  query(prompt: string, observeContent?: (event: AgentEvent) => void): AsyncIterable<AgentEvent>;
  stop(): Promise<void>;
  hibernate?(): void;
  clearContext?(): Promise<void>;
  dispose(): void;
}

export const CONSULTATION_IDLE_TEARDOWN_MINUTES = 5;
const NO_CONCLUSION = 'The consultant finished without submitting a conclusion. You can follow up in the same session.';

interface Turn {
  startedAt: number;
  stopping?: Promise<void>;
  drained: boolean;
}

interface Entry extends ConsultationRecord {
  session?: Consultant;
  turn?: Turn;
  transcriptSave?: ReturnType<typeof setTimeout>;
}

interface Reservation {
  entry: Entry;
  admitted: boolean;
}

interface ConsultantSinks {
  event(event: AgentEvent): void;
  phase(activity: string): void;
  disconnected(error: string): void;
}

interface Dependencies {
  owner(ctx: AppToolContext): ConsultationOwner | undefined;
  providers(projectId: string): readonly AgentProvider[] | undefined;
  profiles(): AppSettings['agentProfiles'];
  create(owner: ConsultationOwner, provider: AgentProvider, id: string, prefs: WorktreePrefs, sinks: ConsultantSinks, resume?: boolean): Consultant;
  store?: typeof consultationStore;
  clearContext?(snapshot: ConsultationSnapshot): Promise<void>;
  timer?: Pick<IdleTrackerDeps, 'setTimer' | 'clearTimer'>;
  update(snapshot: ConsultationSnapshot): void;
  raw(tabId: string, event: ConsultationRawEvent): void;
  fold(tabId: string, message: AgentMessage): void;
  canDeliver(snapshot: ConsultationSnapshot): boolean;
  deliveryChanged(tabId: string): void;
  wake(snapshot: ConsultationSnapshot, content: string, beforeExecute: () => boolean,
    received: (msgId: string) => void, settled: () => void): Promise<SubmissionResult>;
  report(error: unknown): void;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`);
  return value;
}

function preference(value: unknown, fallback?: string): string | undefined {
  if (value === undefined) return fallback?.trim() || undefined;
  if (typeof value !== 'string') throw new Error('Model and effort preferences must be strings');
  return value.trim() || undefined;
}

export function createConsultationManager(deps: Dependencies) {
  const entries = new Map<string, Entry>();
  const queues = new Map<string, Entry[]>();
  const reservations = new Map<string, Reservation>();
  let sequence = 0;
  const idle = createIdleTracker({
    ...deps.timer,
    timeoutMinutes: CONSULTATION_IDLE_TEARDOWN_MINUTES,
    onIdle(id) {
      const entry = entries.get(id);
      if (!entry?.session?.hibernate || !canHibernate(entry)) return;
      const finish = entry.session.metrics && beginLifecycle(entry.session.metrics, 'hibernate');
      entry.session.hibernate();
      finish?.();
      update(entry, { hibernated: true });
    },
  });

  function canHibernate(entry: Entry) {
    const { state, hibernated } = entry.snapshot;
    return live(entry) && !hibernated && entry.turn?.drained && !entry.turn.stopping
      && (state === 'completed' || state === 'idle');
  }

  function armIdle(entry: Entry) {
    if (entry.session?.hibernate && canHibernate(entry)) idle.arm(entry.snapshot.consultationId);
  }

  function persist(entry: Entry) {
    cancelTranscriptSave(entry);
    try { deps.store?.save(entry); } catch (error) { deps.report(error); }
  }

  function cancelTranscriptSave(entry: Entry) {
    clearTimeout(entry.transcriptSave);
    entry.transcriptSave = undefined;
  }

  function owner(ctx: AppToolContext): ConsultationOwner {
    const view = !ctx.consultationId && ctx.isActive?.() !== false ? deps.owner(ctx) : undefined;
    if (!view) throw new Error('Missing or stale trusted Agent View binding');
    return view;
  }

  function owned(view: ConsultationOwner) {
    return [...entries.values()].filter(({ snapshot }) =>
      snapshot.ownerTabId === view.tabId && snapshot.ownerAgentViewId === view.sessionId && snapshot.projectId === view.projectId);
  }

  function find(view: ConsultationOwner, id: unknown): Entry {
    const entry = owned(view).find(({ snapshot }) => snapshot.consultationId === id);
    if (!entry) throw new Error('consultation_not_found');
    return entry;
  }

  function update(entry: Entry, patch: Partial<ConsultationSnapshot>) {
    entry.snapshot = { ...entry.snapshot, ...patch };
    if (live(entry)) persist(entry);
    deps.update({ ...entry.snapshot });
  }

  function live(entry: Entry) {
    return !entry.snapshot.dismissed && entries.get(entry.snapshot.consultationId) === entry;
  }

  function requireConsultant(ctx: AppToolContext) {
    const entry = ctx.consultationId ? entries.get(ctx.consultationId) : undefined;
    if (!entry || ctx.projectId !== entry.snapshot.projectId || ctx.provider !== entry.snapshot.provider
      || ctx.isActive?.() === false) throw new Error('consultation_not_found');
    if (!live(entry)) throw new Error('consultation_closed');
    return entry;
  }

  function record(entry: Entry, event: ConsultationRawEvent['event']) {
    if (!live(entry)) return;
    const raw = { consultationId: entry.snapshot.consultationId, offset: entry.history.length, event };
    entry.history.push(raw);
    if (deps.store && !entry.transcriptSave) {
      entry.transcriptSave = setTimeout(() => persist(entry), 250);
    }
    deps.raw(entry.snapshot.ownerTabId, raw);
  }

  function release(entry: Entry) {
    idle.forget(entry.snapshot.consultationId);
    const session = entry.session;
    entry.session = undefined;
    session?.dispose();
  }

  function forget(entry: Entry, clearContext = deps.clearContext): Promise<void> | undefined {
    const { snapshot, session } = entry;
    deps.store?.remove(snapshot.projectId, snapshot.consultationId);
    cancelTranscriptSave(entry);
    idle.forget(snapshot.consultationId);
    entry.session = undefined;
    const cleanup = session?.clearContext
      ? session.clearContext()
      : clearContext?.(snapshot);
    if (cleanup) return cleanup.catch(deps.report).finally(() => session?.dispose());
    else session?.dispose();
  }

  function createSession(view: ConsultationOwner, entry: Entry, resume?: boolean) {
    const { consultationId, provider } = entry.snapshot;
    return deps.create(view, provider, consultationId, entry.prefs ?? {}, {
      event: event => record(entry, { ...event }),
      phase: activity => {
        if (live(entry) && entry.snapshot.state === 'starting') update(entry, { activity });
      },
      disconnected: error => {
        if (!live(entry) || !entry.session || entry.snapshot.hibernated) return;
        if (entry.session.metrics) beginLifecycle(entry.session.metrics, 'disconnect')('transport');
        release(entry);
        if (entry.turn && (entry.snapshot.state === 'starting' || entry.snapshot.state === 'running')) {
          settle(entry, entry.turn, 'failed', error);
        } else {
          update(entry, { state: entry.delivery && entry.snapshot.state === 'completed' ? 'completed' : 'failed', error });
        }
      },
    }, resume);
  }

  function enqueue(entry: Entry) {
    const tabId = entry.snapshot.ownerTabId;
    const queue = queues.get(tabId) ?? [];
    queue.push(entry);
    queues.set(tabId, queue);
  }

  function removeDelivery(entry: Entry) {
    const tabId = entry.snapshot.ownerTabId;
    const queue = queues.get(tabId);
    if (queue) {
      const remaining = queue.filter(item => item !== entry);
      if (remaining.length) queues.set(tabId, remaining);
      else queues.delete(tabId);
    }
    entry.delivery = undefined;
  }

  function syncIdle(tabId: string) {
    if (reservations.has(tabId)) return;
    const entry = queues.get(tabId)?.[0];
    if (entry?.delivery?.status !== 'unsent' || !deps.canDeliver(entry.snapshot)) return;
    const reservation = { entry, admitted: false };
    reservations.set(tabId, reservation);
    void deliver(reservation, entry.delivery).catch(deps.report);
  }

  function finishDelivery(entry: Entry, readyForReview: boolean) {
    removeDelivery(entry);
    const { state, error } = entry.snapshot;
    update(entry, {
      waitingForDelivery: undefined, readyForReview,
      ...(state === 'completed' && error ? { state: 'failed' } : {}),
    });
  }

  async function deliver(reservation: Reservation, delivery: ConsultationDelivery) {
    const { entry } = reservation;
    const snapshot = entry.snapshot;
    const turn = entry.turn;
    const { ownerTabId: tabId, consultationId, provider } = snapshot;
    let deferred = false;
    let received = false;
    const current = () => entries.get(consultationId) === entry;
    const pending = () => live(entry) && entry.delivery === delivery;
    try {
      delivery.status = 'in-flight';
      // A failed durable write must stop dispatch. The last saved record may still be unsent.
      cancelTranscriptSave(entry);
      deps.store?.save(entry);
      const { state, content, model, duration } = delivery;
      const notice = state === 'completed' ? 'Consultant submitted a conclusion' : 'Consultation status';
      let settled!: () => void;
      const execution = new Promise<void>(resolve => { settled = resolve; });
      const result = await deps.wake(snapshot, `[${notice} for ${consultationId}]\n\n${content}`, () => {
        if (!pending()) return false;
        deferred = !deps.canDeliver(snapshot);
        reservation.admitted = !deferred;
        return reservation.admitted;
      }, msgId => {
        if (!reservation.admitted || received || !current()) return;
        received = true;
        if (state !== 'idle') {
          const metadata = [model, `${duration}s`].filter(Boolean).join(' · ');
          const summary = firstNonEmptyLine(content);
          deps.fold(tabId, {
            type: 'fold_markdown', msgId, label: consultationFoldLabel(provider),
            subtitle: summary ? `${metadata} — ${summary}` : metadata,
            body: { content },
          });
        }
        if (pending()) {
          finishDelivery(entry, false);
        } else if (live(entry) && entry.turn === turn && !entry.delivery) {
          update(entry, { readyForReview: false });
        }
      }, settled);
      if (!received && pending()) {
        if (!result.ok && deferred && result.error.code === SUBMISSION_ERROR.NOT_SENT) {
          delivery.status = 'unsent';
          persist(entry);
        } else {
          finishDelivery(entry, true);
          deps.report(result.ok ? 'Consultation receipt arrived after the owner changed' : result.error.message);
        }
      }
      if (result.ok || isSubmissionUncertain(result.error)) await execution;
    } catch (error) {
      if (pending()) finishDelivery(entry, true);
      deps.report(error);
    } finally {
      if (reservations.get(tabId) === reservation) {
        reservations.delete(tabId);
        syncIdle(tabId);
        deps.deliveryChanged(tabId);
      }
    }
  }

  function settle(entry: Entry, turn: Turn, state: ConsultationDelivery['state'], content: string) {
    const { ownerTabId, confirmedModel, requestedModel } = entry.snapshot;
    const settledAt = Date.now();
    entry.delivery = {
      status: 'unsent', sequence: ++sequence, state, content,
      model: confirmedModel ?? requestedModel, duration: ((settledAt - turn.startedAt) / 1000).toFixed(1),
    };
    enqueue(entry);
    update(entry, {
      state, settledAt, activity: undefined, waitingForDelivery: true, readyForReview: undefined,
      ...(state === 'completed' ? { conclusion: content } : { error: content }),
    });
    syncIdle(ownerTabId);
    deps.deliveryChanged(ownerTabId);
  }

  async function run(entry: Entry, session: Consultant, turn: Turn, prompt: string, initialize: boolean, wasHibernated: boolean) {
    const metrics = session.metrics && beginTurn(session.metrics, {
      model: entry.snapshot.confirmedModel ?? entry.prefs?.model, effort: entry.prefs?.effort,
    });
    let outcome: TurnMetric['outcome'] | undefined;
    try {
      if (initialize || wasHibernated) {
        const finish = session.metrics && beginLifecycle(session.metrics, wasHibernated ? 'wake' : 'cold_start');
        let failure: 'auth' | 'initialization' = 'initialization';
        try {
          if (initialize) {
            const caps = await session.initialize();
            if (!live(entry)) return;
            if (caps.authRequired) {
              failure = 'auth';
              throw new Error('auth_required: Sign in to the consultation provider before trying again.');
            }
            update(entry, { state: 'running', confirmedModel: caps.currentModel, activity: undefined });
            metrics?.event({ type: 'status', payload: { model: caps.currentModel } });
            metrics?.effort(caps.currentEffort ?? entry.prefs?.effort);
          } else {
            await session.wake?.();
          }
          if (finish) metrics?.wake(finish());
        } catch (error) {
          finish?.(failure);
          throw error;
        }
      }

      if (!live(entry) || turn.stopping || entry.snapshot.state !== 'running') return;
      const input = `Consultation ID: ${entry.snapshot.consultationId}\nRead the project without making changes. Use ${NOTES_TOOL.LIST} and ${NOTES_TOOL.GET} to read Notes shared by this root project. Submit your final conclusion using ${CONSULTATION_TOOL.SUBMIT}({ consultationId, content }). Use the ID above and put the full conclusion in content.\n\n${prompt}`;
      record(entry, { type: 'message', payload: { type: 'user', msgId: randomUUID(), content: prompt } });
      for await (const event of session.query(input, metrics?.event)) {
        metrics?.event(event);
        if (!live(entry)) return;
        record(entry, { ...event });
        if (event.type === 'error') throw new Error(event.error);
        if (event.type === 'auth_required') throw new Error('auth_required: Consultation provider requires sign-in.');
        if (event.type === 'capabilities' && event.caps.currentModel) update(entry, { confirmedModel: event.caps.currentModel });
      }
      if (live(entry) && entry.snapshot.state === 'running' && !turn.stopping) {
        settle(entry, turn, 'idle', NO_CONCLUSION);
      }
    } catch (error) {
      outcome = 'error';
      if (live(entry) && (entry.snapshot.state === 'starting' || entry.snapshot.state === 'running') && !turn.stopping) {
        release(entry);
        settle(entry, turn, 'failed', error instanceof Error ? error.message : String(error));
      }
    } finally {
      metrics?.finish(turn.stopping || !live(entry) ? 'aborted' : entry.snapshot.state === 'failed' ? 'error' : outcome);
      turn.drained = true;
      if (entry.transcriptSave) persist(entry);
      armIdle(entry);
    }
  }

  function dispatch(entry: Entry, prompt: string, initialize: boolean, start?: () => Consultant) {
    idle.touch(entry.snapshot.consultationId);
    const wasHibernated = entry.snapshot.hibernated === true;
    const turn: Turn = {
      startedAt: Date.now(), drained: false,
    };
    entry.turn = turn;
    update(entry, {
      state: initialize ? 'starting' : 'running', startedAt: turn.startedAt, settledAt: undefined,
      readyForReview: undefined, error: undefined, hibernated: undefined,
    });
    const receipt = { consultationId: entry.snapshot.consultationId, provider: entry.snapshot.provider, state: entry.snapshot.state };
    void Promise.resolve().then(() => {
      if (!live(entry)) return;
      try {
        if (start) entry.session = start();
      } catch (error) {
        turn.drained = true;
        settle(entry, turn, 'failed', error instanceof Error ? error.message : String(error));
        return;
      }
      if (entry.session) return run(entry, entry.session, turn, prompt, initialize, wasHibernated);
    }).catch(deps.report);
    return receipt;
  }

  function close(match: (snapshot: ConsultationSnapshot) => boolean) {
    for (const [id, entry] of entries) {
      if (!match(entry.snapshot)) continue;
      if (entry.transcriptSave) persist(entry);
      entries.delete(id);
      release(entry);
      const tabId = entry.snapshot.ownerTabId;
      if (reservations.get(tabId)?.entry === entry) reservations.delete(tabId);
      removeDelivery(entry);
    }
  }

  return {
    list(ctx: AppToolContext) {
      const view = owner(ctx);
      const allowed = deps.providers(view.projectId) ?? [];
      const profiles = deps.profiles();
      return {
        enabled: allowed.length > 0, callerProvider: view.provider,
        profiles: discoverAgentProfiles(profiles, 'consultant', allowed),
        providers: allowed.map(provider => {
          const profile = selectAgentProfile(profiles, 'consultant', provider);
          return { provider, defaultModel: profile?.model, defaultEffort: profile?.effort };
        }),
        activeConsultations: owned(view).filter(live).map(({ snapshot }) => ({ ...snapshot })),
      };
    },
    consult(args: Record<string, unknown>, ctx: AppToolContext) {
      const view = owner(ctx);
      const prompt = text(args.prompt, 'prompt');
      if (args.consultationId !== undefined) {
        if (args.profile !== undefined) throw new Error('Profile is only supported when starting a consultation');
        const entry = find(view, text(args.consultationId, 'consultationId'));
        if (entry.snapshot.dismissed || entry.snapshot.state === 'failed') throw new Error('consultation_closed');
        if (entry.delivery || (entry.turn && (!entry.turn.drained || entry.turn.stopping))) throw new Error('busy');
        if (!(deps.providers(view.projectId) ?? []).includes(entry.snapshot.provider)) {
          throw new Error('Consultation provider is disabled. Enable it in Project Edit.');
        }
        if (entry.session) dispatch(entry, prompt, false);
        else dispatch(entry, prompt, true, () => createSession(view, entry, true));
        return { consultationId: entry.snapshot.consultationId, state: 'running' as const };
      }
      if (args.provider !== undefined && !isAgentProvider(args.provider)) throw new Error('Invalid consultation provider');
      const defaults = selectAgentProfile(deps.profiles(), 'consultant', args.provider,
        args.profile === undefined ? undefined : text(args.profile, 'profile'));
      const target = defaults?.provider ?? args.provider;
      const provider = (deps.providers(view.projectId) ?? []).find(candidate => candidate === target);
      if (!provider) throw new Error('Consultation provider is disabled. Enable it in Project Edit.');

      const model = preference(args.model, defaults?.model);
      const effort = preference(args.effort, args.model === undefined ? defaults?.effort : undefined);
      const prefs = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
      const id = randomUUID();
      const entry: Entry = { snapshot: {
        consultationId: id, ownerTabId: view.tabId, ownerAgentViewId: view.sessionId, projectId: view.projectId,
        provider, requestedModel: model, state: 'starting', startedAt: Date.now(), dismissed: false,
      }, history: [], prefs };
      entries.set(id, entry);
      return dispatch(entry, prompt, true, () => createSession(view, entry));
    },
    get(args: Record<string, unknown>, ctx: AppToolContext) {
      const view = owner(ctx);
      if (args.consultationId !== undefined) return { ...find(view, text(args.consultationId, 'consultationId')).snapshot };
      const latest = owned(view).reverse().map(({ snapshot }) => snapshot)
        .filter(snapshot => !snapshot.dismissed || snapshot.conclusion !== undefined)
        .sort((a, b) => (b.settledAt ?? b.startedAt) - (a.settledAt ?? a.startedAt)).at(0);
      return latest ? { ...latest } : null;
    },
    async stop(args: Record<string, unknown>, ctx: AppToolContext) {
      const entry = find(owner(ctx), text(args.consultationId, 'consultationId'));
      const { turn, session } = entry;
      const { STATUS } = WORK_INTERRUPT;
      if (!live(entry) || !turn || !session || turn.drained || entry.snapshot.state !== 'running') return { status: STATUS.NOT_RUNNING };
      turn.stopping ??= session.stop().then(() => {
        if (live(entry) && entry.snapshot.state === 'running') update(entry, { state: 'idle', settledAt: Date.now(), activity: undefined });
      }).catch(error => {
        if (live(entry) && entry.snapshot.state === 'running' && turn.drained) settle(entry, turn, 'idle', NO_CONCLUSION);
        throw error;
      }).finally(() => {
        turn.stopping = undefined;
        armIdle(entry);
      });
      await turn.stopping;
      return { status: STATUS.REQUESTED };
    },
    authorizeConsultant(ctx: AppToolContext): void {
      requireConsultant(ctx);
    },
    submit(args: Record<string, unknown>, ctx: AppToolContext) {
      const id = text(args.consultationId, 'consultationId');
      if (ctx.consultationId !== id) throw new Error('consultation_not_found');
      const entry = requireConsultant(ctx);
      if (!entry.turn || entry.turn.stopping || entry.snapshot.state !== 'running') throw new Error('consultation_not_running');
      settle(entry, entry.turn, 'completed', text(args.content, 'content'));
      return { consultationId: id, state: 'completed' as const };
    },
    listForTab(tabId: string) {
      return [...entries.values()].filter(entry => entry.snapshot.ownerTabId === tabId && live(entry)).map(({ snapshot }) => ({ ...snapshot }));
    },
    ownersForProject(projectId: string) {
      const records = deps.store?.read(projectId) ?? [];
      return [...new Set(records.map(({ snapshot }) => snapshot.ownerAgentViewId))];
    },
    attach(view: ConsultationOwner) {
      let records: ConsultationRecord[];
      try { records = deps.store?.read(view.projectId, view.sessionId) ?? []; }
      catch (error) { deps.report(error); return; }
      for (const record of records) {
        const { snapshot } = record;
        if (entries.has(snapshot.consultationId)) continue;
        const entry: Entry = { ...record };
        entries.set(snapshot.consultationId, entry);
        const interrupted = entry.delivery?.status === 'in-flight';
        if (interrupted) entry.delivery = undefined;
        if (entry.delivery) {
          sequence = Math.max(sequence, entry.delivery.sequence);
        }
        const state = snapshot.state === 'running' ? 'idle' : snapshot.state === 'starting' ? 'failed' : snapshot.state;
        update(entry, {
          ownerTabId: view.tabId, state, activity: undefined,
          waitingForDelivery: entry.delivery ? true : undefined,
          ...(interrupted ? { readyForReview: true } : {}),
          hibernated: state === 'completed' || state === 'idle' ? true : undefined,
          ...(snapshot.state === 'starting' ? { settledAt: Date.now(), error: 'Consultation startup was interrupted.' } : {}),
          ...(snapshot.state === 'running' ? { settledAt: Date.now() } : {}),
        });
        if (entry.delivery) enqueue(entry);
      }
      queues.get(view.tabId)?.sort((a, b) => a.delivery!.sequence - b.delivery!.sequence);
    },
    history(tabId: string, id: string) {
      const entry = entries.get(id);
      return entry?.snapshot.ownerTabId === tabId && live(entry) ? [...entry.history] : [];
    },
    dismiss(tabId: string, id: string) {
      const entry = entries.get(id);
      if (!entry || entry.snapshot.ownerTabId !== tabId || !live(entry)) return false;
      void forget(entry);
      removeDelivery(entry);
      const reservation = reservations.get(tabId);
      if (reservation?.entry === entry && !reservation.admitted) reservations.delete(tabId);
      update(entry, { dismissed: true, waitingForDelivery: undefined });
      entry.history = [];
      syncIdle(tabId);
      deps.deliveryChanged(tabId);
      return true;
    },
    syncIdle,
    hasPending(tabId: string) { return queues.has(tabId) || reservations.has(tabId); },
    closeTab(tabId: string) { close(snapshot => snapshot.ownerTabId === tabId); },
    closeProject(projectId: string) { close(snapshot => snapshot.projectId === projectId); },
    async removeSaved(projectId: string, ownerAgentViewId?: string, clearContext = deps.clearContext) {
      const records = deps.store?.read(projectId, ownerAgentViewId) ?? [];
      const pending: Promise<void>[] = [];
      const ownedRecords = new Map(records.map(record => [record.snapshot.consultationId, record]));
      for (const [id, entry] of entries) {
        const { snapshot } = entry;
        if (snapshot.projectId === projectId && (ownerAgentViewId === undefined || snapshot.ownerAgentViewId === ownerAgentViewId)) {
          ownedRecords.set(id, entry);
        }
      }
      for (const [id, record] of ownedRecords) {
        const cleanup = !record.snapshot.dismissed && forget(record, clearContext);
        if (cleanup) pending.push(cleanup);
        const entry = entries.get(id);
        if (entry && !entry.snapshot.dismissed) {
          removeDelivery(entry);
          update(entry, { dismissed: true, waitingForDelivery: undefined });
        }
        entries.delete(id);
      }
      for (const { snapshot } of ownedRecords.values()) {
        const tabId = snapshot.ownerTabId;
        const reservation = reservations.get(tabId);
        if (reservation && !reservation.admitted && !live(reservation.entry)) reservations.delete(tabId);
        syncIdle(tabId);
        deps.deliveryChanged(tabId);
      }
      await Promise.all(pending);
    },
    dispose() { close(() => true); },
  };
}

export type ConsultationManager = ReturnType<typeof createConsultationManager>;
