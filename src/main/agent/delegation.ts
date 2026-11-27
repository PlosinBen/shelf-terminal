import { AGENT_INPUT_SOURCE, createAgentInputMessage, type AgentInputMessage } from '@shared/agent-input';
import {
  DELEGATION as D, sameAgentView, type AgentViewRef, type DelegationView,
  type ReportSummary, type DelegationSnapshot, type DeliveryReceipt,
} from '@shared/agent-delegation';

interface ResultSlot { content: string; state: NonNullable<DelegationSnapshot['resultState']> }
interface Report extends ReportSummary { content: string; sequence: number }
interface Autopilot {
  firstTask?: string; ended: boolean; workIds: Set<string>; reports: Report[]; noticeError?: string;
}
interface Entry extends Omit<DelegationSnapshot, 'resultState' | 'autopilot'> {
  result: ResultSlot | null; pilot?: Autopilot; latestMessageId?: string;
}
export interface DelegationDeps {
  views(): DelegationView[];
  deliver(target: DelegationView, message: AgentInputMessage, received: () => void): Promise<DeliveryReceipt>;
  changed(): void;
  mintId(): string;
}

/** Memory only. All mutations and authority checks happen in main, not in UI projections. */
export function createDelegationService(deps: DelegationDeps) {
  const entries = new Map<string, Entry>();
  let reportSequence = 0;
  const reminders = new Set<string>();
  const paused = new Set<string>();
  const selections = new Map<string, AgentViewRef>();
  const key = (view: AgentViewRef) => JSON.stringify([view.projectId, view.agentViewId]);
  const live = (ref: AgentViewRef) => {
    const view = deps.views().find(v => sameAgentView(v, ref));
    if (!view) throw new Error('Agent View is no longer open');
    return view;
  };
  const get = (id: string) => {
    const entry = entries.get(id);
    if (!entry) throw new Error(D.ERROR.MISSING);
    return entry;
  };
  const requireRole = (entry: Entry, caller: AgentViewRef, role?: 'main' | 'spike') => {
    live(caller);
    if (role ? !sameAgentView(entry[role], caller) : !sameAgentView(entry.main, caller) && !sameAgentView(entry.spike, caller)) {
      throw new Error(D.ERROR.FORBIDDEN);
    }
  };
  const incoming = (ref: AgentViewRef) => [...entries.values()].find(e => !e.pilot?.ended && sameAgentView(e.spike, ref));
  const checkTarget = (caller: AgentViewRef, ref: AgentViewRef) => {
    live(caller);
    const target = live(ref);
    if (sameAgentView(caller, target)) throw new Error('Cannot delegate to this same View');
    if (!target.worktree) throw new Error('Only worktree Project agents can receive delegations');
    if (!target.available) throw new Error('Agent View is not available');
    if (incoming(target)) throw new Error(D.ERROR.OCCUPIED);
    return target;
  };
  const snapshot = (e: Entry): DelegationSnapshot => ({
    id: e.id, main: { ...(deps.views().find(v => sameAgentView(v, e.main)) ?? e.main) },
    spike: { ...(deps.views().find(v => sameAgentView(v, e.spike)) ?? e.spike) }, intervening: e.intervening,
    ...(e.pilot ? { autopilot: { waiting: !!e.pilot.firstTask, ended: e.pilot.ended, paused: paused.has(key(e.main)),
      reports: e.pilot.reports.map(summary), noticeError: e.pilot.noticeError } } : {}),
    progress: e.progress, resultState: e.result?.state ?? null, delivery: e.delivery ? { ...e.delivery } : null,
  });
  const text = (value: string) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('Non-empty text is required');
    return value;
  };
  const message = (source: DelegationView, content: string) => {
    const result = createAgentInputMessage({
      source: { kind: AGENT_INPUT_SOURCE.AGENT, agentViewId: source.agentViewId, displayName: source.displayName }, content,
    });
    if (!result.ok) throw new Error(result.error);
    return result.message;
  };
  function summary(report: Report): ReportSummary {
    const { reportId, delegationId, child, workId, summary } = report;
    return { reportId, delegationId, child: { ...child }, workId, summary };
  }
  function ownedReports(caller: AgentViewRef, readyOnly = false) {
    live(caller);
    if (readyOnly && paused.has(key(caller))) return [];
    return [...entries.values()]
      .filter(e => sameAgentView(e.main, caller) && (!readyOnly || !e.pilot?.ended))
      .flatMap(e => e.pilot?.reports ?? [])
      .sort((a, b) => a.sequence - b.sequence);
  }
  function ownedReport(caller: AgentViewRef, reportId: string) {
    const report = ownedReports(caller).find(r => r.reportId === reportId);
    if (!report) throw new Error('Report is unavailable for this parent');
    return report;
  }
  async function notify(entry: Entry, reports: Report[], single = false) {
    if (!reports.length) return;
    const parentKey = key(entry.main);
    if (!single && reminders.has(parentKey)) return;
    if (!single) reminders.add(parentKey);
    const instruction = single ? `Read only report ${reports[0].reportId} with ${D.TOOL.GET}.`
      : `Use ${D.TOOL.LIST} with readyOnly=true to list reports ready for automatic delivery and ${D.TOOL.GET} to read them.`;
    let error: string | undefined;
    try {
      const receipt = await deps.deliver(live(entry.main), message(entry.spike,
        `[Shelf Autopilot] ${instruction} Use ${D.TOOL.CONSUME} when handled. Review the task and send follow-up work with ${D.TOOL.SEND} if needed.`), () => {});
      if (receipt.state !== D.DELIVERY.RECEIVED) error = receipt.error ?? receipt.state;
    } catch (cause) { error = String(cause); }
    // Keep an uncertain notification claimed. A user can explicitly send the report again.
    if (entry.pilot) entry.pilot.noticeError = error;
    deps.changed();
  }
  const send = async (entry: Entry, content: string): Promise<DeliveryReceipt & { workId?: string }> => {
    if (entry.pilot?.ended) throw new Error(D.ERROR.MISSING);
    if (entry.pilot?.firstTask) throw new Error('Waiting for initial Autopilot dispatch');
    const target = live(entry.spike);
    if (!target.available) throw new Error('Agent View is not available');
    if (entry.intervening) throw new Error(D.ERROR.INTERVENING);
    const task = text(content);
    const workId = entry.pilot ? deps.mintId() : undefined;
    if (workId && entry.pilot) entry.pilot.workIds.add(workId);
    const instructions = workId
      ? `Work ID: ${workId}. Use ${D.TOOL.RESULT} with delegationId, workId and content for questions or results. Include the tested commit and verification outcome when reporting code changes. Leave merge and cleanup to the user.`
      : `Report progress with ${D.TOOL.PROGRESS} and explicitly submit final text with ${D.TOOL.RESULT}, using this delegationId. Result submission does not end this delegation.`;
    const input = message(live(entry.main), `[Shelf delegation ${entry.id}]\n${instructions}\n\n${task}`);
    entry.latestMessageId = input.msgId;
    const receipt = await deps.deliver(target, input, () => {
      if (entries.get(entry.id) !== entry || entry.latestMessageId !== input.msgId) return;
      entry.delivery = { state: D.DELIVERY.RECEIVED }; deps.changed();
    });
    if (entries.get(entry.id) === entry && entry.latestMessageId === input.msgId) { entry.delivery = receipt; deps.changed(); }
    return workId ? { ...receipt, workId } : receipt;
  };
  return {
    isAutopilotWorker(view: AgentViewRef) {
      return !!incoming(view)?.pilot;
    },
    reserve(main: AgentViewRef, spike: DelegationView, content: string) {
      const caller = live(main);
      if (incoming(spike)) throw new Error(D.ERROR.OCCUPIED);
      const existing = deps.views().find(v => sameAgentView(v, spike));
      if (existing?.running) throw new Error('Child Agent is running');
      const firstTask = text(content);
      const id = deps.mintId();
      entries.set(id, { id, main: caller, spike, intervening: false, progress: '', delivery: null, result: null,
        pilot: { firstTask, ended: false, workIds: new Set(), reports: [] } });
      deps.changed();
    },
    initFailure(view: AgentViewRef, error: string) {
      const entry = incoming(view);
      if (entry?.pilot?.firstTask) {
        entry.pilot.noticeError = error;
        deps.changed();
      }
    },
    async ready(view: DelegationView) {
      const entry = incoming(view);
      const firstTask = entry?.pilot?.firstTask;
      if (!view.available || !entry?.pilot || !firstTask) return;
      // Claim before dispatch so duplicate ready events cannot repeat the task.
      entry.spike = view;
      delete entry.pilot.firstTask;
      delete entry.pilot.noticeError;
      try { await send(entry, firstTask); }
      catch (error) { entry.delivery = { state: D.DELIVERY.FAILED, error: String(error) }; }
      deps.changed();
    },
    listReports(caller: AgentViewRef, readyOnly = false) {
      const reports = ownedReports(caller, readyOnly).map(summary);
      reminders.delete(key(caller));
      return { count: reports.length, reports };
    },
    getReport(caller: AgentViewRef, id: string) {
      const r = ownedReport(caller, id);
      return { ...summary(r), content: r.content };
    },
    consumeReport(caller: AgentViewRef, id: string) {
      const report = ownedReport(caller, id);
      const pilot = get(report.delegationId).pilot!;
      pilot.reports.splice(pilot.reports.indexOf(report), 1);
      const remaining = ownedReports(caller).length;
      if (!remaining) reminders.delete(key(caller));
      deps.changed();
      return { remaining };
    },
    async sendReport(id: string, reportId: string) {
      const entry = get(id);
      const report = entry.pilot?.reports.find(r => r.reportId === reportId);
      if (!report) throw new Error('Report no longer available');
      await notify(entry, [report], true);
    },
    async resumeReports(id: string) {
      const entry = get(id);
      paused.delete(key(entry.main));
      reminders.delete(key(entry.main));
      const reports = [...entries.values()].filter(e => sameAgentView(e.main, entry.main) && !e.pilot?.ended)
        .flatMap(e => e.pilot?.reports ?? []);
      deps.changed();
      await notify(entry, reports);
    },
    snapshots: () => [...entries.values()].map(snapshot),
    candidates(caller: AgentViewRef) {
      live(caller);
      return deps.views().filter(v => v.worktree && !sameAgentView(v, caller)).map(view => ({
        view, unavailableReason: incoming(view) ? D.ERROR.OCCUPIED : !view.available ? 'Agent View is not available' : null,
      }));
    },
    select(caller: AgentViewRef, target: AgentViewRef) {
      const view = checkTarget(caller, target);
      selections.set(key(caller), { projectId: view.projectId, agentViewId: view.agentViewId });
      return view;
    },
    async start(caller: AgentViewRef, target: AgentViewRef, content: string) {
      text(content);
      const selected = selections.get(key(caller));
      if (!selected || !sameAgentView(selected, target)) throw new Error('Select this target in the Shelf picker first');
      const spike = checkTarget(caller, target);
      const entry: Entry = { id: deps.mintId(), main: live(caller), spike, intervening: false, progress: '', result: null, delivery: null };
      selections.delete(key(caller)); entries.set(entry.id, entry); deps.changed();
      return { delegationId: entry.id, delivery: await send(entry, content) };
    },
    async send(caller: AgentViewRef, id: string, content: string) {
      const entry = get(id); requireRole(entry, caller, 'main');
      return send(entry, content);
    },
    status(caller: AgentViewRef, id?: string) {
      const relevant = id ? [get(id)] : [...entries.values()].filter(e => sameAgentView(e.main, caller) || sameAgentView(e.spike, caller));
      live(caller);
      return relevant.map(e => {
        requireRole(e, caller);
        const view = deps.views().find(v => sameAgentView(v, e.spike));
        const execution = view?.running ? 'running' : 'idle';
        return { delegationId: e.id, intervening: e.intervening, hasResult: !!e.result || !!e.pilot?.reports.length,
          ...(e.pilot ? { autopilot: true, ended: e.pilot.ended, child: e.spike.agentViewId, projectId: e.spike.projectId,
            name: e.spike.projectName, execution: view?.available ? execution : 'unknown' } : {}),
          resultState: e.result?.state ?? null, available: view?.available ?? false,
          delivery: e.delivery ? { ...e.delivery } : null };
      });
    },
    progress(caller: AgentViewRef, id: string, content: string) {
      const entry = get(id); requireRole(entry, caller, 'spike');
      entry.progress = text(content); deps.changed();
    },
    submit(caller: AgentViewRef, id: string, content: string, workId?: string) {
      const entry = get(id); requireRole(entry, caller, 'spike');
      if (entry.pilot) {
        if (workId && !entry.pilot.workIds.has(workId)) throw new Error('Unknown work ID for this delegation');
        const body = text(content);
        const child = { projectId: entry.spike.projectId, agentViewId: entry.spike.agentViewId };
        const report = { reportId: deps.mintId(), delegationId: id, child, workId, content: body, summary: body.slice(0, 120),
          sequence: ++reportSequence };
        entry.pilot.reports.push(report);
        deps.changed();
        if (!entry.pilot.ended && !paused.has(key(entry.main))) void notify(entry, [report]);
        return;
      }
      if (entry.result) throw new Error(D.ERROR.RESULT_EXISTS);
      entry.result = { content: text(content), state: D.RESULT.READY }; deps.changed();
    },
    intervene(id: string, enabled: boolean) {
      const entry = get(id);
      if (entry.pilot?.ended || entry.pilot?.firstTask) throw new Error('Child is not under active control');
      const spike = live(entry.spike);
      entry.intervening = enabled; deps.changed(); return { ...spike };
    },
    assertUserInput(tabId: string) {
      const entry = [...entries.values()].find(e => !e.pilot?.ended && e.spike.tabId === tabId);
      if (entry && !entry.intervening) throw new Error('This View has a delegation; use Intervene before sending user input');
    },
    pauseReports(tabId: string) {
      const entry = [...entries.values()].find(e => e.pilot && !e.pilot.ended && e.main.tabId === tabId);
      if (entry && !paused.has(key(entry.main))) { paused.add(key(entry.main)); deps.changed(); }
    },
    async extract(id: string) {
      const entry = get(id);
      const slot = entry.result;
      if (!slot || slot.state !== D.RESULT.READY) throw new Error('No result is ready for extraction');
      const main = live(entry.main);
      if (!main.available) throw new Error('Main Agent View is not available');
      const input = message(live(entry.spike), `[Shelf delegation ${entry.id} result]\n\n${slot.content}`);
      slot.state = D.RESULT.EXTRACTING; deps.changed();
      const received = () => {
        if (entries.get(id) === entry && entry.result === slot) { entry.result = null; deps.changed(); }
      };
      let receipt: DeliveryReceipt;
      try { receipt = await deps.deliver(main, input, received); }
      catch (error) { receipt = { state: D.DELIVERY.UNKNOWN, error: String(error) }; }
      if (receipt.state === D.DELIVERY.RECEIVED) received();
      else if (entries.get(id) === entry && entry.result === slot) {
        slot.state = receipt.state === D.DELIVERY.FAILED ? D.RESULT.READY : D.RESULT.UNKNOWN; deps.changed();
      }
      return receipt;
    },
    stop(id: string, discard = false) {
      const entry = get(id);
      if (entry.pilot) {
        entry.pilot.ended = true;
        delete entry.pilot.firstTask;
        deps.changed();
        return;
      }
      if (entry.result && !discard) throw new Error(D.ERROR.DISCARD);
      entries.delete(id); deps.changed();
    },
    prepareClose(tabIds: string[], discard = false) {
      const removed = deps.views().filter(v => tabIds.includes(v.tabId));
      const affected = [...entries.values()].filter(e => tabIds.includes(e.main.tabId) || tabIds.includes(e.spike.tabId)
        || removed.some(v => sameAgentView(v, e.spike)));
      if (!discard && affected.some(e => e.result)) return false;
      for (const entry of affected) {
        if (entry.pilot) {
          entry.pilot.ended = true;
          delete entry.pilot.firstTask;
        } else entries.delete(entry.id);
      }
      for (const view of removed) { paused.delete(key(view)); reminders.delete(key(view)); }
      for (const [caller, target] of selections) {
        if (removed.some(v => key(v) === caller || sameAgentView(v, target))) selections.delete(caller);
      }
      if (affected.length) deps.changed();
      return true;
    },
  };
}
export type DelegationService = ReturnType<typeof createDelegationService>;
