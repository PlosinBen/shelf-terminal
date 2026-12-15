import { transferredAgentTabs } from '../project-window-state';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { AgentProvider, Connection } from '@shared/types';
import { PROJECT_MUTATION } from '@shared/project-mutations';
import { MessageList } from './agent/MessageList';
import { InputZone } from './agent/InputZone';
import { StatusBar } from './agent/StatusBar';
import { DecisionPanel } from './agent/DecisionPanel';
import { PlanPanel } from './agent/PlanPanel';
import { BackgroundTasksPanel } from './agent/BackgroundTasksPanel';
import { ConsultationBar } from './agent/ConsultationBar';
import { ConsultationInspectPanel } from './agent/ConsultationInspectPanel';
import { createConsultationStore, type ConsultationStore } from '../consultationStore';
import { ConnectionOverlay } from './agent/ConnectionOverlay';
import { AuthPane } from './agent/AuthPane';
import { ShelfMcpBanner } from './agent/ShelfMcpBanner';
import {
  initTab as initTabStore,
  flushAgentChunks,
  useAgentTab,
} from '../agentTabStore';
import { emitAgent, emitUpdateProject } from '../events';
import { useTabConnectionHealth, useStore } from '../store';
import { DELEGATION } from '@shared/agent-delegation';
import { DelegationPanel } from './agent/DelegationPanel';
import { linkSourceAttributes } from '@shared/link-open-intent';

interface Props {
  tabId: string;
  sessionId: string;
  cwd: string;
  connection: Connection;
  provider: AgentProvider;
  projectId: string;
  visible: boolean;
}

/**
 * Layout coordinator for an agent tab. Holds three concerns the
 * sub-components can't reasonably own:
 *
 * 1. **Per-tab lifecycle** — mount the main-issued stable session binding from
 *    canonical Project.agentViews, initTab, and emit init.
 *    Store removal belongs to actual tab teardown, not React component unmount.
 * 2. **Capability-driven persist** — when the provider reports
 *    capabilities (after any config-edit turn), commit the backend's
 *    current* into canonical `Project.agentViews[sessionId].prefs` (needs projectId;
 *    sub-components don't have it). The config-edit *action* itself is
 *    emitted directly by DecisionPanel (agent:send + configEdit), not
 *    routed through here.
 * 3. **Retry-init intent** — delegated to App so retries read durable prefs
 *    before restarting the same session.
 *
 * Everything else lives in the sub-components subscribing to
 * `useAgentTab(tabId)` directly. AuthPane gates chat during sign-in.
 * The hidden composer stays mounted so a reconnect that requires sign-in
 * preserves local text and attachments.
 */
export function AgentView({ tabId, sessionId, cwd, connection, provider, projectId, visible }: Props) {
  const { projects } = useStore();
  // Derive index from stable id every render — projectIndex (array
  // position) shifts when user reorders projects via drag, which
  // would otherwise point this AgentView at the wrong project's
  // prefs / sessionIds. See GOTCHAS "AgentView projectIndex drift".
  const projectIndex = projects.findIndex((p) => p.id === projectId);
  const savedPrefs = projects[projectIndex]?.agentViews[sessionId]?.prefs;
  const displayName = projects[projectIndex]?.tabs.find(tab => tab.id === tabId)?.label ?? provider;

  const tabState = useAgentTab(tabId);
  const authRequired = tabState?.authRequired ?? null;
  const connectionDead = useTabConnectionHealth(tabId)?.state === 'dead';
  const connectionBlocked = !!tabState?.recoveringConnection || connectionDead;
  const [consultations, setConsultations] = useState<ConsultationStore>();
  const [consultationId, setConsultationId] = useState<string | null>(null);
  const [, refreshConsultations] = useReducer((revision: number) => revision + 1, 0);
  const consultationRows = consultations?.rows() ?? [];
  const inspected = consultationRows.find(row => row.consultationId === consultationId && row.state !== 'failed');
  const inspectionOpen = !!inspected;
  useEffect(() => {
    if (!inspectionOpen) setConsultationId(null);
  }, [inspectionOpen]);

  // rootRef is the paste/drop target — InputZone's useAttachmentPaste
  // attaches to it so paste anywhere inside the agent area is
  // captured, not just inside the textarea.
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const focusComposer = useCallback(() => {
    if (visible && !authRequired) inputRef.current?.focus();
  }, [visible, authRequired]);

  // Per-tab lifecycle. initTab is idempotent + keyed on tabId; the
  // dependency list intentionally only includes tabId because cwd /
  // connection / provider / sessionId never change for a mounted
  // AgentView (they come from the tab's identity).
  useEffect(() => {
    if (transferredAgentTabs.delete(tabId)) return;
    initTabStore(tabId, { sessionId, provider, intent: savedPrefs });
    // `opts.intent` flows main-side through AGENT_INIT → getCapabilities so
    // session-stateful providers (Copilot) can seed their closures BEFORE
    // emitting the first capabilities event. Without this, copilot's
    // `currentPermissionMode` reports its hardcoded 'default' on every
    // reconnect, overwriting the warm-started actual* in agentTabStore.
    emitAgent('agent:init', { tabId, cwd, connection, provider, sessionId, opts: { intent: savedPrefs, projectId, displayName } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);
  // Flush the current batch on unmount even when the store survives the View.
  useEffect(() => () => flushAgentChunks(tabId), [tabId]);

  // Main registers the owner tab when it receives the init above. Transferred
  // tabs already have a renderer binding when they mount.
  useEffect(() => {
    const store = createConsultationStore(window.shelfApi.consultation, tabId, refreshConsultations);
    setConsultations(store);
    setConsultationId(null);
    return () => store.dispose();
  }, [tabId]);
  useEffect(() => {
    if (tabState?.initStatus === 'ready') emitAgent(DELEGATION.EVENT.RENAME, { tabId, displayName });
  }, [tabId, displayName, tabState?.initStatus]);

  /**
   * Capability-driven persist: when provider re-broadcasts capabilities
   * (after /model X slash, picker pick, or any setX), commit the backend's
   * reported current* to canonical `Project.agentViews[sessionId].prefs` if it differs from
   * what's saved.
   *
   * Forward each report once; main compares against latest saved prefs inside
   * its mutation queue. Comparing here can drop an A→B→A change while B is pending.
   * Unchanged reports and unconfirmed native defaults are durable no-ops.
   *
   * This is what makes the config-edit path (/model X or the picker →
   * agent:send → provider slash → capabilities) eventually update canonical
   * `Project.agentViews[sessionId].prefs` through the project mutation boundary — there is no
   * renderer-side optimistic write; persist follows the backend's capabilities
   * event.
   */
  const capabilities = tabState?.capabilities;
  // A prefs mutation must not replay an older provider snapshot (e.g. when
  // clearing an unavailable model). Persist each newly reported snapshot once.
  const persistedCapabilities = useRef<typeof capabilities>(undefined);
  useEffect(() => {
    if (!capabilities || capabilities === persistedCapabilities.current) return;
    persistedCapabilities.current = capabilities;
    const { confirmedPrefs, defaultedPrefs, permissionControl, currentModel, currentEffort, currentPermissionMode } = capabilities;
    emitUpdateProject(projectId, {
      kind: PROJECT_MUTATION.AGENT_REPORT, sessionId,
      report: { confirmedPrefs, defaultedPrefs, permissionControl, currentModel, currentEffort, currentPermissionMode },
    });
  }, [capabilities, projectId, sessionId]);

  const handleRetryInit = useCallback(() => {
    emitAgent('agent:retryInit', { tabId });
  }, [tabId]);

  return (
    <div className="agent-workspace">
      <div className="agent-view" ref={rootRef} {...linkSourceAttributes(projectId, tabId)}>
        <ShelfMcpBanner tabId={tabId} />
        {!authRequired && <MessageList tabId={tabId} visible={visible} composerRef={inputRef} />}
        <div className="agent-bottom-panels">
          {!authRequired && <>
            <DecisionPanel tabId={tabId} visible={visible} paneRef={rootRef} composerRef={inputRef} composing={composing} focusComposer={focusComposer} />
            <PlanPanel tabId={tabId} />
            <BackgroundTasksPanel tabId={tabId} />
          </>}
          <DelegationPanel tabId={tabId} />
          {consultations && <ConsultationBar rows={consultationRows} listError={consultations.listError()}
            selectedId={consultationId}
            onView={id => setConsultationId(current => current === id ? null : id)}
            onDismiss={id => consultations.dismiss(id)} />}
        </div>
        {(!authRequired || connectionBlocked) && <ConnectionOverlay tabId={tabId} onRetry={handleRetryInit} />}
        {authRequired && <AuthPane tabId={tabId} connectionBlocked={connectionBlocked} />}
        <InputZone
          tabId={tabId}
          projectId={projectId}
          cwd={cwd}
          connection={connection}
          visible={visible}
          rootRef={rootRef}
          inputRef={inputRef}
          composing={composing}
        />
        {!authRequired && <StatusBar tabId={tabId} provider={provider} visible={visible} focusComposer={focusComposer} />}
      </div>
      {consultations && inspected && <ConsultationInspectPanel key={inspected.consultationId}
        row={inspected} store={consultations} onClose={() => setConsultationId(null)} />}
    </div>
  );
}
