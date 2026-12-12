import { discoverAgentProfiles, selectAgentProfile } from '@shared/agent-profiles';
import { isAgentProvider } from '@shared/agent-providers';
import { randomUUID } from 'node:crypto';
import { consultationFoldLabel, CONSULTATION_TOOL, type ConsultationRawEvent, type ConsultationSnapshot } from '@shared/agent-consultation';
import { firstNonEmptyLine } from '@shared/first-non-empty-line';
import { WORK_INTERRUPT } from '@shared/agent-queue-cancel';
import type { AgentMessage, AgentProvider, AppSettings } from '@shared/types';
import type { WorktreePrefs } from '@shared/worktree-agent-prefs';
import type { AppToolContext } from './app-tool';
import type { AgentEvent } from './types';

export interface ConsultationOwner {
  tabId: string;
  sessionId: string;
  projectId: string;
  provider: AgentProvider;
}

interface Consultant {
  initialize(): Promise<{ currentModel?: string; authRequired?: boolean }>;
  query(prompt: string): AsyncIterable<AgentEvent>;
  stop(): Promise<void>;
  dispose(): void;
}

const NO_CONCLUSION = 'The consultant finished without submitting a conclusion. You can follow up in the same session.';

interface Turn {
  startedAt: number;
  userPrompt: number;
  stopping?: Promise<void>;
  drained: boolean;
}

interface Entry {
  snapshot: ConsultationSnapshot;
  history: ConsultationRawEvent[];
  session?: Consultant;
  turn?: Turn;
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
  create(owner: ConsultationOwner, provider: AgentProvider, id: string, prefs: WorktreePrefs, sinks: ConsultantSinks): Consultant;
  update(snapshot: ConsultationSnapshot): void;
  raw(tabId: string, event: ConsultationRawEvent): void;
  fold(tabId: string, message: AgentMessage): void;
  wake(snapshot: ConsultationSnapshot, content: string, stillCurrent: () => boolean): Promise<void>;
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
  const userPrompts = new Map<string, number>();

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
    deps.update({ ...entry.snapshot });
  }

  function live(entry: Entry) {
    return !entry.snapshot.dismissed && entries.get(entry.snapshot.consultationId) === entry;
  }

  function record(entry: Entry, event: ConsultationRawEvent['event']) {
    if (!live(entry)) return;
    const raw = { consultationId: entry.snapshot.consultationId, offset: entry.history.length, event };
    entry.history.push(raw);
    deps.raw(entry.snapshot.ownerTabId, raw);
  }

  function release(entry: Entry) {
    const session = entry.session;
    entry.session = undefined;
    session?.dispose();
  }

  function settle(entry: Entry, turn: Turn, state: 'completed' | 'failed' | 'idle', content: string) {
    const { ownerTabId, consultationId, provider, confirmedModel, requestedModel } = entry.snapshot;
    const settledAt = Date.now();
    const sameTopic = () => (userPrompts.get(ownerTabId) ?? 0) === turn.userPrompt;
    const notify = () => live(entry) && entry.turn === turn && sameTopic();
    if (state !== 'idle') {
      const model = confirmedModel ?? requestedModel;
      const duration = ((settledAt - turn.startedAt) / 1000).toFixed(1);
      const metadata = [model, `${duration}s`].filter(Boolean).join(' · ');
      const summary = firstNonEmptyLine(content);
      deps.fold(ownerTabId, {
        type: 'fold_markdown', msgId: randomUUID(), label: consultationFoldLabel(provider),
        subtitle: summary ? `${metadata} — ${summary}` : metadata,
        body: { content },
      });
    }
    update(entry, {
      state, settledAt, activity: undefined, readyForReview: !sameTopic(),
      ...(state === 'completed' ? { conclusion: content } : { error: content }),
    });
    if (notify()) {
      const notice = state === 'completed' ? 'Consultant submitted a conclusion' : 'Consultation status';
      void deps.wake(entry.snapshot, `[${notice} for ${consultationId}]\n\n${content}`, notify).catch(error => {
        if (live(entry) && entry.turn === turn) update(entry, { readyForReview: true });
        deps.report(error);
      });
    }
  }

  async function run(entry: Entry, session: Consultant, turn: Turn, prompt: string, initialize: boolean) {
    try {
      if (initialize) {
        const caps = await session.initialize();
        if (!live(entry)) return;
        if (caps.authRequired) throw new Error('auth_required: Sign in to the consultation provider before trying again.');
        update(entry, { state: 'running', confirmedModel: caps.currentModel, activity: undefined });
      }
      if (!live(entry) || turn.stopping || entry.snapshot.state !== 'running') return;
      const input = `Consultation ID: ${entry.snapshot.consultationId}\nRead the project without making changes. Submit your final conclusion using ${CONSULTATION_TOOL.SUBMIT}({ consultationId, content }). Use the ID above and put the full conclusion in content.\n\n${prompt}`;
      record(entry, { type: 'message', payload: { type: 'user', msgId: randomUUID(), content: prompt } });
      for await (const event of session.query(input)) {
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
      if (live(entry) && (entry.snapshot.state === 'starting' || entry.snapshot.state === 'running') && !turn.stopping) {
        release(entry);
        settle(entry, turn, 'failed', error instanceof Error ? error.message : String(error));
      }
    } finally {
      turn.drained = true;
    }
  }

  function dispatch(entry: Entry, prompt: string, initialize: boolean, start?: () => Consultant) {
    const turn: Turn = {
      startedAt: Date.now(), userPrompt: userPrompts.get(entry.snapshot.ownerTabId) ?? 0, drained: false,
    };
    entry.turn = turn;
    update(entry, {
      state: initialize ? 'starting' : 'running', startedAt: turn.startedAt, settledAt: undefined,
      readyForReview: undefined, error: undefined,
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
      if (entry.session) return run(entry, entry.session, turn, prompt, initialize);
    }).catch(deps.report);
    return receipt;
  }

  function close(match: (snapshot: ConsultationSnapshot) => boolean) {
    for (const [id, entry] of entries) {
      if (!match(entry.snapshot)) continue;
      entries.delete(id);
      release(entry);
      userPrompts.delete(entry.snapshot.ownerTabId);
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
        if (!entry.turn?.drained || entry.turn.stopping) throw new Error('busy');
        if (!(deps.providers(view.projectId) ?? []).includes(entry.snapshot.provider)) {
          throw new Error('Consultation provider is disabled. Enable it in Project Edit.');
        }
        const { consultationId } = dispatch(entry, prompt, false);
        return { consultationId, state: 'running' as const };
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
      }, history: [] };
      entries.set(id, entry);
      return dispatch(entry, prompt, true, () => deps.create(view, provider, id, prefs, {
        event: event => record(entry, { ...event }),
        phase: activity => {
          if (live(entry) && entry.snapshot.state === 'starting') update(entry, { activity });
        },
        disconnected: error => {
          if (!live(entry) || !entry.session) return;
          release(entry);
          if (entry.turn && (entry.snapshot.state === 'starting' || entry.snapshot.state === 'running')) {
            settle(entry, entry.turn, 'failed', error);
          } else {
            update(entry, { state: 'failed', error });
          }
        },
      }));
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
      }).finally(() => { turn.stopping = undefined; });
      await turn.stopping;
      return { status: STATUS.REQUESTED };
    },
    submit(args: Record<string, unknown>, ctx: AppToolContext) {
      const id = text(args.consultationId, 'consultationId');
      const entry = entries.get(id);
      if (!entry || ctx.consultationId !== id || ctx.projectId !== entry.snapshot.projectId
        || ctx.provider !== entry.snapshot.provider || ctx.isActive?.() === false) throw new Error('consultation_not_found');
      if (!live(entry)) throw new Error('consultation_closed');
      if (!entry.turn || entry.turn.stopping || entry.snapshot.state !== 'running') throw new Error('consultation_not_running');
      settle(entry, entry.turn, 'completed', text(args.content, 'content'));
      return { consultationId: id, state: 'completed' as const };
    },
    listForTab(tabId: string) {
      return [...entries.values()].filter(entry => entry.snapshot.ownerTabId === tabId && live(entry)).map(({ snapshot }) => ({ ...snapshot }));
    },
    history(tabId: string, id: string) {
      const entry = entries.get(id);
      return entry?.snapshot.ownerTabId === tabId && live(entry) ? [...entry.history] : [];
    },
    dismiss(tabId: string, id: string) {
      const entry = entries.get(id);
      if (!entry || entry.snapshot.ownerTabId !== tabId || !live(entry)) return false;
      update(entry, { dismissed: true });
      release(entry);
      entry.history = [];
      return true;
    },
    userPrompt(tabId: string) { userPrompts.set(tabId, (userPrompts.get(tabId) ?? 0) + 1); },
    closeTab(tabId: string) {
      close(snapshot => snapshot.ownerTabId === tabId);
      userPrompts.delete(tabId);
    },
    closeProject(projectId: string) { close(snapshot => snapshot.projectId === projectId); },
    dispose() { close(() => true); userPrompts.clear(); },
  };
}

export type ConsultationManager = ReturnType<typeof createConsultationManager>;
