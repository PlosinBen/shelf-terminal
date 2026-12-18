import { AGENT_INPUT_SOURCE, createAgentInputMessage, type AgentInputMessage } from '@shared/agent-input';
import { WORK_INTERRUPT, type WorkInterruptResult } from '@shared/agent-queue-cancel';
import {
  AUTOPILOT_FOLD_LABEL, DELEGATION as D, sameAgentView, workerFoldLabel, type AgentViewRef, type DelegationView,
  type ReportSummary, type DelegationSnapshot, type DeliveryReceipt, type HandoffFold,
} from '@shared/agent-delegation';
import { firstNonEmptyLine } from '@shared/first-non-empty-line';

import { AUTOPILOT as A, type AutopilotParent } from '@shared/autopilot';
import type { WorkNoteSelection } from '@shared/note-assignment';
import { NOTES_TOOL } from '@shared/markdown-note';

interface ExecutionActivity { queueBusy: boolean; activeExecutions: number; serverExecutions: number }

export function delegationRunning(activity: ExecutionActivity) {
  return activity.queueBusy || activity.activeExecutions > 0 || activity.serverExecutions > 0;
}

export function updateQueueActivity(activity: ExecutionActivity, items: readonly unknown[], changed: () => void) {
  const busy = items.length > 0;
  if (activity.queueBusy === busy) return false;
  activity.queueBusy = busy;
  changed();
  return true;
}

interface ResultSlot { content: string; state: NonNullable<DelegationSnapshot['resultState']> }
interface Report extends ReportSummary { content: string; sequence: number }
interface Autopilot {
  activeWork?: { workId: string; msgId: string; noteId?: string };
  firstTask?: string; firstNotes?: WorkNoteSelection; firstActive?: () => boolean;
  dispatching?: Promise<void>; ended: boolean; workIds: Set<string>; reports: Report[]; noticeError?: string; initError?: string;
  initializationRetried?: boolean;
}
interface Entry extends Omit<DelegationSnapshot, 'resultState' | 'autopilot'> {
  result: ResultSlot | null; pilot?: Autopilot; latestMessageId?: string;
}

function workerReportFold(worker: DelegationView, content: string): HandoffFold {
  return { label: workerFoldLabel(worker.projectName), subtitle: firstNonEmptyLine(content), body: { content } };
}

export interface DelegationDeps {
  views(): DelegationView[];
  deliver(target: DelegationView, message: AgentInputMessage, received: () => void, settled?: (failure?: string) => void, fold?: HandoffFold, beforeExecute?: () => void): Promise<DeliveryReceipt>;
  consultPending?(tabId: string): boolean;
  interrupt?(caller: AgentViewRef, worker: DelegationView, delegationId: string, msgId: string): Promise<WorkInterruptResult>;
  changed(): void;
  mintId(): string;
  catalog?(): DelegationView[];
  occupied?(ref: AgentViewRef): boolean;
  activeParent?(ref: AgentViewRef): boolean;
  requireActiveTask?(caller: AgentViewRef, worker: AgentViewRef): void;
  recordWork?(ref: AgentViewRef, delegationId: string, workId: string, notes?: WorkNoteSelection, check?: () => void): void | Promise<void>;
  workNoteActivityChanged?(parent: AgentViewRef): void;
  checkWorkNote?(delegationId: string, workId: string): void;
  rollbackUndeliveredNote?(delegationId: string, workId: string): Promise<void>;
  closing?(ref: AgentViewRef): boolean;
  connect?(ref: AgentViewRef): Promise<void>;
}

/** Memory only. All mutations and authority checks happen in main, not in UI projections. */
export function createDelegationService(deps: DelegationDeps) {
  const entries = new Map<string, Entry>();
  let reportSequence = 0;
  const reminders = new Set<string>();
  const heldReminders = new Set<string>();
  const paused = new Map<string, AutopilotParent['reportState']>();
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function cancelTimer(id: string) {
    clearTimeout(idleTimers.get(id));
    idleTimers.delete(id);
  }
  function syncIdle(parent: AgentViewRef) {
    const id = key(parent);
    const view = deps.views().find(v => sameAgentView(v, parent));
    if (view && deps.consultPending?.(view.tabId)) { cancelTimer(id); return; }
    if (!paused.has(id) && view?.available && heldReminders.delete(id)) {
      void notifyReadyReports(parent);
    }
    if (paused.get(id) !== A.REPORT_STATE.WAITING) return;
    if (!view?.available || view.running) { cancelTimer(id); return; }
    if (idleTimers.has(id)) return;
    idleTimers.set(id, setTimeout(() => {
      cancelTimer(id);
      const current = deps.views().find(v => sameAgentView(v, parent));
      if (current?.available && !current.running && !deps.consultPending?.(current.tabId)) void resumeParentReports(parent);
    }, 10_000));
  }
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
    const current = live(caller);
    if (sameAgentView(entry.main, caller)) entry.main = current;
    if (sameAgentView(entry.spike, caller)) entry.spike = current;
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
    if (target.running) throw new Error('Agent View is running');
    if (incoming(target) || deps.occupied?.(target)) throw new Error(D.ERROR.OCCUPIED);
    return target;
  };
  function currentView(saved: DelegationView): DelegationView {
    const view = deps.views().find(v => sameAgentView(v, saved));
    return view ? { ...view } : { ...saved, available: false, running: false, initError: undefined, connectionDead: true };
  }
  function snapshot(e: Entry): DelegationSnapshot {
    const spike = currentView(e.spike);
    const pilot = e.pilot;
    return {
      id: e.id, main: currentView(e.main), spike, intervening: e.intervening,
      ...(pilot ? { autopilot: {
        waiting: !!pilot.firstTask, ended: pilot.ended, paused: paused.has(key(e.main)),
        reports: pilot.reports.map(summary), noticeError: pilot.noticeError,
        initError: pilot.ended || spike.available ? undefined : pilot.initError ?? spike.initError,
      } } : {}),
      progress: e.progress, resultState: e.result?.state ?? null, delivery: e.delivery ? { ...e.delivery } : null,
    };
  }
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
  function queueReminderFold(reports: Report[]): HandoffFold {
    const items = reports.map(report => ({
      worker: currentView(get(report.delegationId).spike).projectName,
      summary: firstNonEmptyLine(report.content),
    }));
    const count = items.length;
    return {
      label: AUTOPILOT_FOLD_LABEL,
      subtitle: `${count} ${count === 1 ? 'report' : 'reports'} ready · ${items.map(item => item.worker).join(', ')}`,
      body: { content: items.map(item => `- ${item.worker} — ${item.summary}`).join('\n') },
    };
  }
  async function notify(entry: Entry, reports: Report[], single = false, connectParent?: (parent: AgentViewRef) => Promise<void>) {
    if (!reports.length) return;
    const parentKey = key(entry.main);
    if (!single && reminders.has(parentKey)) return;
    if (!single && deps.consultPending?.(currentView(entry.main).tabId)) {
      heldReminders.add(parentKey);
      return;
    }
    if (!single) reminders.add(parentKey);
    const instruction = single ? `Read only report ${reports[0].reportId} with ${D.TOOL.GET}.`
      : `Use ${D.TOOL.LIST} with readyOnly=true to list reports ready for automatic delivery and ${D.TOOL.GET} to read them.`;
    let error: string | undefined;
    let deferred = false;
    try {
      if (connectParent && !currentView(entry.main).available) await connectParent(entry.main);
      if (single && !entry.pilot?.reports.includes(reports[0])) throw new Error('Report no longer available');
      const parent = live(entry.main);
      const fold = single ? workerReportFold(currentView(entry.spike), reports[0].content)
        : queueReminderFold(ownedReports(parent, true));
      const receipt = await deps.deliver(parent, message(entry.spike,
        `[Shelf Autopilot] ${instruction} Use ${D.TOOL.CONSUME} when handled. Review the task and send follow-up work with ${D.TOOL.SEND} if needed.`), () => {}, undefined, fold,
        single ? undefined : () => {
          if (paused.has(parentKey) || deps.consultPending?.(parent.tabId)) {
            deferred = true;
            throw new Error('Automatic report reminder deferred');
          }
        });
      if (receipt.state !== D.DELIVERY.RECEIVED) error = receipt.error ?? receipt.state;
    } catch (cause) { error = String(cause); }
    if (deferred) {
      reminders.delete(parentKey);
      heldReminders.add(parentKey);
      syncIdle(entry.main);
      return;
    }
    // Keep an uncertain notification claimed. A user can explicitly send the report again.
    if (entry.pilot) entry.pilot.noticeError = error;
    deps.changed();
  }
  async function resumeParentReports(parent: AgentViewRef) {
    cancelTimer(key(parent));
    paused.delete(key(parent));
    reminders.delete(key(parent));
    heldReminders.delete(key(parent));
    deps.changed();
    await notifyReadyReports(parent);
  }
  async function notifyReadyReports(parent: AgentViewRef) {
    const active = [...entries.values()].filter(e => e.pilot && !e.pilot.ended && sameAgentView(e.main, parent));
    if (active.length) await notify(active[0], active.flatMap(e => e.pilot!.reports));
  }
  function queueReport(entry: Entry, body: string, workId?: string) {
    const pilot = entry.pilot!;
    const child = { projectId: entry.spike.projectId, agentViewId: entry.spike.agentViewId };
    const report = { reportId: deps.mintId(), delegationId: entry.id, child, workId, content: body,
      summary: body.slice(0, 120), sequence: ++reportSequence };
    pilot.reports.push(report);
    deps.changed();
    if (!pilot.ended && !paused.has(key(entry.main))) void notify(entry, [report]);
  }
  const send = async (entry: Entry, content: string, notes?: WorkNoteSelection, active = () => true): Promise<DeliveryReceipt & { workId?: string }> => {
    if (entry.pilot?.ended) throw new Error(D.ERROR.MISSING);
    if (deps.closing?.(entry.spike)) throw new Error('Worktree is closing');
    const target = live(entry.spike);
    if (!target.available) throw new Error('Agent View is not available');
    if (entry.intervening) throw new Error(D.ERROR.INTERVENING);
    const pilot = entry.pilot;
    if (pilot && (pilot.firstTask || pilot.activeWork || target.running)) throw new Error(D.ERROR.BUSY);
    const task = text(content);
    const workId = entry.pilot ? deps.mintId() : undefined;
    if (notes?.workNote && !workId) throw new Error('Work Notes require Autopilot');
    const instructions = workId
      ? `Work ID: ${workId}. Use ${D.TOOL.RESULT} with delegationId, workId and content for questions or results. Include the tested commit and verification outcome when reporting code changes. The parent coordinates any permitted merge and cleanup through Shelf.`
      : `Report progress with ${D.TOOL.PROGRESS} and explicitly submit final text with ${D.TOOL.RESULT}, using this delegationId. Result submission does not end this delegation.`;
    const noteInstructions = notes?.workNote
      ? `\nWork Note: ${notes.workNote.id} (revision ${notes.workNote.revision}). Re-read it using ${NOTES_TOOL.GET} immediately before submitting and include the current workNoteRevision.`
        + (notes.referenceNotes ?? []).map(note => `\nReference Note: ${note.id} (revision ${note.revision}).`).join('')
      : '';
    const input = message(live(entry.main), `[Shelf delegation ${entry.id}]\n${instructions}${noteInstructions}\n\n${task}`);
    entry.latestMessageId = input.msgId;
    // Reserve synchronously across receipt, timeout and report submission until execution settles.
    if (pilot && workId) {
      pilot.activeWork = { workId, msgId: input.msgId, noteId: notes?.workNote?.id };
      if (notes?.workNote) deps.workNoteActivityChanged?.(entry.main);
    }
    let failureReceipt: DeliveryReceipt | undefined;
    let noteRollback: Promise<void> | undefined;
    const rollbackNote = () => {
      if (!notes?.workNote || !workId) return;
      noteRollback ??= deps.rollbackUndeliveredNote?.(entry.id, workId).catch(error => {
        if (entries.get(entry.id) === entry) {
          queueReport(entry, `Work Note assignment could not be released after failed delivery. ${String(error)}`, workId);
        }
      });
      return noteRollback;
    };
    const settled = (failure?: string) => {
      if (!pilot || pilot.activeWork?.msgId !== input.msgId) return;
      delete pilot.activeWork;
      if (notes?.workNote) deps.workNoteActivityChanged?.(entry.main);
      if (failure && entries.get(entry.id) === entry) {
        failureReceipt = { state: D.DELIVERY.FAILED, error: failure };
        entry.delivery = failureReceipt;
        queueReport(entry, `Assignment could not start in ${entry.spike.projectName}. ${failure}`, workId);
        void rollbackNote();
      }
    };
    let receipt: DeliveryReceipt;
    try {
      if (pilot && workId) {
        const check = () => {
          if (!active() || entries.get(entry.id) !== entry || pilot.ended || entry.intervening || deps.closing?.(entry.spike)) {
            throw new Error('Delegation changed before dispatch');
          }
          const current = live(entry.spike);
          if (!current.available || current.tabId !== target.tabId) throw new Error('Agent View changed before dispatch');
          if (current.running) throw new Error(D.ERROR.BUSY);
          deps.requireActiveTask?.(entry.main, entry.spike);
        };
        const persisted = deps.recordWork?.(target, entry.id, workId, notes, check);
        if (persisted) {
          await persisted;
          try {
            check();
            deps.checkWorkNote?.(entry.id, workId);
          } catch (error) {
            await rollbackNote();
            throw error;
          }
        }
        pilot.workIds.add(workId);
      }
      receipt = await deps.deliver(target, input, () => {
        if (entries.get(entry.id) !== entry || entry.latestMessageId !== input.msgId) return;
        entry.delivery = { state: D.DELIVERY.RECEIVED }; deps.changed();
      }, settled, undefined, notes?.workNote && workId ? () => deps.checkWorkNote?.(entry.id, workId) : undefined);
    } catch (error) {
      settled();
      throw error;
    }
    receipt = failureReceipt ?? receipt;
    if (receipt.state === D.DELIVERY.FAILED) {
      await rollbackNote();
      settled();
    }
    if (entries.get(entry.id) === entry && entry.latestMessageId === input.msgId) { entry.delivery = receipt; deps.changed(); }
    return workId ? { ...receipt, workId } : receipt;
  };
  return {
    activeNoteWork(delegationId: string, noteId: string) {
      const active = entries.get(delegationId)?.pilot?.activeWork;
      return active?.noteId === noteId ? active.workId : undefined;
    },
    isAutopilotWorker(view: AgentViewRef) {
      return !!incoming(view)?.pilot || !!deps.occupied?.(view);
    },
    hasIncoming(view: AgentViewRef) { return !!incoming(view); },
    reserve(main: AgentViewRef, spike: DelegationView, content: string | undefined, id = deps.mintId(), firstNotes?: WorkNoteSelection, firstActive?: () => boolean) {
      const caller = live(main);
      if (incoming(spike)) throw new Error(D.ERROR.OCCUPIED);
      const existing = deps.views().find(v => sameAgentView(v, spike));
      if (existing?.running) throw new Error('Child Agent is running');
      const firstTask = content === undefined ? undefined : text(content);
      entries.set(id, { id, main: caller, spike, intervening: false, progress: '', delivery: null, result: null,
        pilot: { firstTask, firstNotes, firstActive, ended: false, workIds: new Set(), reports: [] } });
      deps.changed();
    },
    restore(main: DelegationView, spike: DelegationView, id: string, workIds: string[] = []) {
      const previous = entries.get(id);
      if (previous?.pilot) {
        previous.main = main; previous.spike = spike; previous.pilot.ended = false;
        deps.changed();
        return;
      }
      if (incoming(spike)) throw new Error(D.ERROR.OCCUPIED);
      entries.set(id, { id, main, spike, intervening: false, progress: '', delivery: null, result: null,
        pilot: { ended: false, workIds: new Set(workIds), reports: [] } });
      deps.changed();
    },
    recover(main: DelegationView, spike: DelegationView, id: string, workIds?: string[]) {
      const entry = entries.get(id);
      if (entry?.intervening) throw new Error(D.ERROR.INTERVENING);
      if (entry?.pilot) {
        delete entry.pilot.firstTask;
        delete entry.pilot.firstNotes;
        delete entry.pilot.firstActive;
      }
      this.restore(main, spike, id, workIds);
    },
    claimInitializationRetry(view: AgentViewRef) {
      const entry = incoming(view);
      if (!entry?.pilot?.firstTask || entry.intervening || entry.pilot.initializationRetried
        || deps.closing?.(view)) return false;
      const worker = deps.views().find(v => sameAgentView(v, view));
      if (!worker?.worktree || worker.available || worker.running || worker.initError) return false;
      entry.pilot.initializationRetried = true;
      return true;
    },
    initializationRetried(view: AgentViewRef) {
      return incoming(view)?.pilot?.initializationRetried === true;
    },
    initFailure(view: AgentViewRef, error: string, delegationId?: string) {
      const entry = incoming(view);
      if (!entry?.pilot || (delegationId && entry.id !== delegationId) || entry.pilot.initError === error) return;
      entry.pilot.initError = error;
      queueReport(entry, `Worktree Agent initialization failed in ${entry.spike.projectName}: ${error}. `
        + 'The worktree is still available in Shelf. Ask the user to open the child Agent View to resolve sign-in or retry initialization.');
    },
    async ready(view: DelegationView) {
      const entry = incoming(view);
      const firstTask = entry?.pilot?.firstTask;
      if (!view.available || !entry?.pilot) return;
      if (entry.pilot.initError) {
        delete entry.pilot.initError;
        deps.changed();
      }
      if (entry.pilot.dispatching) return entry.pilot.dispatching;
      if (!firstTask) return;
      if (view.running) {
        entry.pilot.noticeError = 'Child is running. Resume dispatch after it becomes idle.';
        deps.changed();
        return;
      }
      // Claim before dispatch so duplicate ready events cannot repeat the task.
      entry.spike = view;
      delete entry.pilot.firstTask;
      delete entry.pilot.noticeError;
      const pilot = entry.pilot;
      const { firstNotes, firstActive } = pilot;
      delete pilot.firstNotes;
      delete pilot.firstActive;
      pilot.dispatching = send(entry, firstTask, firstNotes, firstActive).then(() => {}, error => {
        entry.delivery = { state: D.DELIVERY.FAILED, error: String(error) };
      }).finally(() => { delete pilot.dispatching; deps.changed(); });
      await pilot.dispatching;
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
    async sendReport(id: string, reportId: string, connectParent?: (parent: AgentViewRef) => Promise<void>) {
      const entry = get(id);
      const report = entry.pilot?.reports.find(r => r.reportId === reportId);
      if (!report) throw new Error('Report no longer available');
      await notify(entry, [report], true, connectParent);
    },
    syncIdle,
    reportState: (parent: AgentViewRef) => paused.get(key(parent)) ?? A.REPORT_STATE.NORMAL,
    pauseParentReports(parent: AgentViewRef) {
      cancelTimer(key(parent));
      paused.set(key(parent), A.REPORT_STATE.PAUSED);
      deps.changed();
    },
    reportsPaused: (parent: AgentViewRef) => paused.has(key(parent)),
    resumeParentReports,
    resumeReports: (id: string) => resumeParentReports(get(id).main),
    snapshots: () => [...entries.values()].map(snapshot),
    candidates(caller: AgentViewRef) {
      live(caller);
      return (deps.catalog?.() ?? deps.views()).filter(v => v.worktree && !sameAgentView(v, caller)).map(view => ({
        view, unavailableReason: !view.agentViewId ? 'No saved Agent View' : deps.closing?.(view) ? 'Worktree is closing' : incoming(view) || deps.occupied?.(view)
          ? D.ERROR.OCCUPIED : view.running ? 'Agent View is running' : null,
      }));
    },
    clearSelection(caller: AgentViewRef) { selections.delete(key(caller)); },
    select(caller: AgentViewRef, target: AgentViewRef) {
      const option = this.candidates(caller).find(c => sameAgentView(c.view, target));
      if (!option || option.unavailableReason) throw new Error(option?.unavailableReason ?? 'Invalid worktree or same View');
      const view = option.view;
      selections.set(key(caller), { projectId: view.projectId, agentViewId: view.agentViewId });
      return view;
    },
    consumeSelection(caller: AgentViewRef, target: AgentViewRef) {
      const selected = selections.get(key(caller));
      if (!selected || !sameAgentView(selected, target)) return false;
      selections.delete(key(caller));
      return true;
    },
    async start(caller: AgentViewRef, target: AgentViewRef, content: string) {
      text(content);
      const selected = selections.get(key(caller));
      if (!selected || !sameAgentView(selected, target)) throw new Error('Select this target in the Shelf picker first');
      selections.delete(key(caller));
      if (deps.connect && !deps.views().some(v => sameAgentView(v, target) && v.available)) await deps.connect(target);
      const spike = checkTarget(caller, target);
      const entry: Entry = { id: deps.mintId(), main: live(caller), spike, intervening: false, progress: '', result: null, delivery: null };
      entries.set(entry.id, entry); deps.changed();
      return { delegationId: entry.id, delivery: await send(entry, content) };
    },
    async send(caller: AgentViewRef, id: string, content: string, notes?: WorkNoteSelection, active?: () => boolean) {
      const entry = get(id); requireRole(entry, caller, 'main');
      if (entry.pilot && !entry.pilot.ended) deps.requireActiveTask?.(caller, entry.spike);
      if (entry.pilot && !entry.pilot.ended && !entry.intervening && (entry.pilot.firstTask || entry.pilot.activeWork)) throw new Error(D.ERROR.BUSY);
      if (entry.pilot && !entry.pilot.ended && !entry.intervening && deps.connect && !deps.views().some(v => sameAgentView(v, entry.spike) && v.available)) {
        await deps.connect(entry.spike);
        requireRole(entry, caller, 'main');
        if (!entry.pilot.ended) deps.requireActiveTask?.(caller, entry.spike);
      }
      return send(entry, content, notes, active);
    },
    async cancelWork(caller: AgentViewRef, id: string, workId: string): Promise<WorkInterruptResult> {
      const entry = get(id);
      requireRole(entry, caller, 'main');
      const pilot = entry.pilot;
      if (!pilot || pilot.ended || deps.closing?.(entry.spike)) throw new Error('Worker is outside active Autopilot control');
      if (entry.intervening) throw new Error(D.ERROR.INTERVENING);
      if (!pilot.workIds.has(workId)) throw new Error('Unknown work ID for this delegation');
      if (pilot.activeWork?.workId !== workId) return { status: WORK_INTERRUPT.STATUS.NOT_RUNNING };
      const worker = live(entry.spike);
      if (!worker.available || !deps.interrupt) throw new Error('Child execution is unavailable');
      return deps.interrupt(caller, worker, id, pilot.activeWork.msgId);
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
            name: e.spike.projectName, activeWorkId: e.pilot.activeWork?.workId, execution: view?.available ? execution : 'unknown' } : {}),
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
        queueReport(entry, text(content), workId);
        return;
      }
      if (entry.result) throw new Error(D.ERROR.RESULT_EXISTS);
      entry.result = { content: text(content), state: D.RESULT.READY }; deps.changed();
    },
    intervene(id: string, enabled: boolean) {
      const entry = get(id);
      if (deps.closing?.(entry.spike)) throw new Error('Worktree is closing');
      if (entry.pilot?.ended || entry.pilot?.firstTask) throw new Error('Child is not under active control');
      const spike = live(entry.spike);
      entry.intervening = enabled; deps.changed(); return { ...spike };
    },
    assertUserInput(tabId: string) {
      const target = deps.views().find(v => v.tabId === tabId);
      if (target && deps.closing?.(target)) throw new Error('Worktree is closing');
      const entry = [...entries.values()].find(e => !e.pilot?.ended && (e.spike.tabId === tabId || deps.views().some(v => v.tabId === tabId && sameAgentView(v, e.spike))));
      if (entry && !entry.intervening) throw new Error('This View has a delegation; use Intervene before sending user input');
    },
    pauseReports(tabId: string) {
      const parent = deps.views().find(v => v.tabId === tabId);
      if (!parent || paused.get(key(parent)) === A.REPORT_STATE.PAUSED) return;
      if ([...entries.values()].some(e => e.pilot && !e.pilot.ended && sameAgentView(e.main, parent)) || deps.activeParent?.(parent)) {
        cancelTimer(key(parent));
        paused.set(key(parent), A.REPORT_STATE.WAITING);
        syncIdle(parent);
        deps.changed();
      }
    },
    async extract(id: string) {
      const entry = get(id);
      const slot = entry.result;
      if (!slot || slot.state !== D.RESULT.READY) throw new Error('No result is ready for extraction');
      const main = live(entry.main);
      if (!main.available) throw new Error('Main Agent View is not available');
      const worker = live(entry.spike);
      const input = message(worker, `[Shelf delegation ${entry.id} result]\n\n${slot.content}`);
      slot.state = D.RESULT.EXTRACTING; deps.changed();
      const received = () => {
        if (entries.get(id) === entry && entry.result === slot) { entry.result = null; deps.changed(); }
      };
      let receipt: DeliveryReceipt;
      try { receipt = await deps.deliver(main, input, received, undefined, workerReportFold(worker, slot.content)); }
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
        delete entry.pilot.firstNotes;
        delete entry.pilot.firstActive;
        deps.changed();
        return;
      }
      if (entry.result && !discard) throw new Error(D.ERROR.DISCARD);
      entries.delete(id); deps.changed();
    },
    suspend(id: string) {
      const entry = entries.get(id);
      if (!entry?.pilot || entry.pilot.ended) return;
      const { pilot } = entry;
      pilot.ended = true;
      if (pilot.firstTask) {
        delete pilot.firstTask;
        const error = 'Parent disconnected before the first assignment was sent.';
        entry.delivery = { state: D.DELIVERY.FAILED, error };
      }
      deps.changed();
    },
    prepareClose(tabIds: string[], discard = false, disconnect = false) {
      const removed = deps.views().filter(v => tabIds.includes(v.tabId));
      const affected = [...entries.values()].filter(e => tabIds.includes(e.main.tabId) || tabIds.includes(e.spike.tabId)
        || removed.some(v => sameAgentView(v, e.spike)));
      if (!discard && affected.some(e => e.result)) return false;
      for (const entry of affected) {
        if (entry.pilot) {
          if (disconnect) continue;
          entry.pilot.ended = true;
          delete entry.pilot.firstTask;
          delete entry.pilot.firstNotes;
          delete entry.pilot.firstActive;
        } else entries.delete(entry.id);
      }
      for (const view of removed) {
        const id = key(view);
        cancelTimer(id); paused.delete(id); reminders.delete(id); heldReminders.delete(id);
      }
      for (const [caller, target] of selections) {
        if (removed.some(v => key(v) === caller || sameAgentView(v, target))) selections.delete(caller);
      }
      if (affected.length) deps.changed();
      return true;
    },
  };
}
export type DelegationService = ReturnType<typeof createDelegationService>;
