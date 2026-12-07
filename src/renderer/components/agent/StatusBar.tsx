import { workspaceControl } from '../../utils/workspace-controls';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { isQuotaResetAt, UNLIMITED_QUOTA_DESCRIPTION } from '@shared/account-quota';
import { CONFIG_CONTROL as CC, isConfigControlPending } from '@shared/agent-config-control';
import { emitAgent } from '../../events';
import type { AgentProvider } from '@shared/types';
import { providerLabel } from '@shared/agent-providers';
import { setLocalPicker, useAgentTab, type StatusSegment } from '../../agentTabStore';
import { useStore } from '../../store';
import { isAutomaticStopRecovery } from '../../agent-connection-recovery';
import { AgentMemory } from '../MemoryDisplay';
import { permissionControlViews, type PermissionControlView } from './permission-control-view';
import { ClearHistoryButton } from './ClearHistoryButton';

interface Props {
  tabId: string;
  provider: AgentProvider;
  visible: boolean;
  focusComposer: () => void;
}

// Keep pointer activation from moving focus to a status-bar button (keybindings-shell#14).
function preserveFocusOnStatusClick(event: MouseEvent) {
  if (event.button === 0 && event.target instanceof Element &&
      event.target.closest('button') && !event.target.closest('dialog')) {
    event.preventDefault();
  }
}

function formatQuotaDescription({ quotaDescription, resetAt }: StatusSegment, now: number): string | undefined {
  if (!quotaDescription || quotaDescription === UNLIMITED_QUOTA_DESCRIPTION || !isQuotaResetAt(resetAt) || resetAt <= now) {
    return quotaDescription;
  }
  const reset = new Date(resetAt);
  const pad = (value: number) => String(value).padStart(2, '0');
  const year = reset.getFullYear() === new Date(now).getFullYear() ? '' : `${reset.getFullYear()}-`;
  return `${quotaDescription} · Resets ${year}${pad(reset.getMonth() + 1)}-${pad(reset.getDate())} ${pad(reset.getHours())}:${pad(reset.getMinutes())}`;
}

function QuotaStatusSegment({ segment }: { segment: StatusSegment }) {
  const descriptionId = useId();
  const { text, severity = 'normal', resetAt } = segment;
  const [, setClock] = useState(Date.now);
  const now = Date.now();
  const description = formatQuotaDescription(segment, now);
  useEffect(() => {
    if (description === segment.quotaDescription || !isQuotaResetAt(resetAt)) return;
    // Chromium timers accept a signed 32-bit delay. Recheck farther resets when the timer wakes.
    const timer = window.setTimeout(() => setClock(Date.now()), Math.min(resetAt - now, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [description, segment.quotaDescription, resetAt, now]);
  return (
    <span
      className="agent-status-seg agent-quota-seg"
      data-severity={severity}
      {...(description ? workspaceControl : {})}
      tabIndex={description ? -1 : undefined}
      aria-describedby={description ? descriptionId : undefined}
      onFocus={() => setClock(Date.now())}
      onMouseEnter={() => setClock(Date.now())}
    >
      <span>{text}</span>
      {description && <span className="agent-quota-tooltip" id={descriptionId} role="tooltip">{description}</span>}
    </span>
  );
}

/**
 * Bottom status bar — running/idle dot, provider label, clickable
 * model / mode / effort segments, context usage, cost, executions, rate-limit
 * segments, Clear History button.
 *
 * Clicking a model / mode / effort segment opens the renderer-local picker
 * (same one /model etc. open) rather than blind-cycling to the next value.
 * Cycle-on-click was easy to misfire — a stray click would silently switch
 * the model with no confirmation. Opening a dismissable picker makes a
 * misclick harmless (Esc closes it) and the selection explicit. Options come
 * from `capabilities`; status-bar selections use independent session control.
 */
export function StatusBar({ tabId, provider, visible, focusComposer }: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const tab = useAgentTab(tabId);
  const control = tab?.configControl;
  const controlsDisabled = tab?.initStatus !== 'ready' || !!(control && (isConfigControlPending(control.state) || control.state === CC.STATE.UNCERTAIN));
  const { settings, processMemorySummary } = useStore();
  const isExecutionActive = tab?.initStatus === 'ready' && tab.isExecutionActive;
  const statusLabel = tab?.recoveringConnection && !isAutomaticStopRecovery(tab)
    ? (tab.initStatus === 'failed' ? 'unavailable' : 'recovering')
    : isExecutionActive ? 'running' : 'idle';
  const statusModel = tab?.actualModel ?? null;
  const permissionMode = tab?.actualPermissionMode ?? 'default';
  const currentEffort = tab?.capabilities?.confirmedPrefs !== undefined
    ? tab.capabilities.currentEffort : tab?.actualEffort ?? 'medium';
  const capabilities = tab?.capabilities ?? null;
  const noSelectableModels = capabilities?.models.length === 0;
  const modelUnavailableText = 'No selectable models';
  const costUsd = tab?.costUsd;
  const numTurns = tab?.numTurns;
  const contextUsage = tab?.contextUsage ?? null;
  const rateLimits = tab?.rateLimits ?? [];
  const credits = tab?.credits ?? null;

  const openSettingsPicker = useCallback((key: PermissionControlView['key'] | 'model' | 'effort') => {
    if (tab?.pendingPermission || tab?.pendingPicker) return;
    focusComposer();
    setLocalPicker(tabId, { key, origin: CC.ORIGIN.STATUS_BAR });
  }, [tabId, tab?.pendingPermission, tab?.pendingPicker, focusComposer]);

  const handleOpenModelPicker = useCallback(() => {
    if (controlsDisabled || !capabilities || capabilities.models.length === 0) return;
    openSettingsPicker('model');
  }, [capabilities, controlsDisabled, openSettingsPicker]);

  const handleOpenPermissionPicker = useCallback((key: PermissionControlView['key']) => {
    if (!controlsDisabled) openSettingsPicker(key);
  }, [controlsDisabled, openSettingsPicker]);

  const handleOpenEffortPicker = useCallback(() => {
    if (controlsDisabled || !capabilities || capabilities.effortLevels.length === 0) return;
    openSettingsPicker('effort');
  }, [capabilities, controlsDisabled, openSettingsPicker]);

  const permissionControls = capabilities ? permissionControlViews({
    permissionModes: capabilities.permissionModes,
    currentPermissionMode: permissionMode,
    permissionControl: capabilities.permissionControl,
  }) : [];
  const currentEffortOption = capabilities?.effortLevels.find((e) => e.value === currentEffort);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || !visible) return;
    const group = bar.querySelector('.agent-status-fields');
    if (!group) return;
    const action = bar.querySelector('.agent-clear-history-trigger');
    let fields = new Set<Element>();

    const updateSeparators = () => {
      const currentFields = Array.from(fields);
      const bounds = currentFields.map(field => field.getBoundingClientRect());
      const actionBounds = action?.getBoundingClientRect();
      currentFields.forEach((field, index) => {
        const current = bounds[index];
        const next = bounds[index + 1] ?? actionBounds;
        const sameRow = next !== undefined && next.height > 0 &&
          next.top < current.bottom && current.top < next.bottom;
        field.toggleAttribute('data-status-separator', sameRow);
      });
    };
    const resize = new ResizeObserver(updateSeparators);
    resize.observe(group);
    if (action) resize.observe(action);

    // Provider metrics can insert, replace or remove fields at the same bar width.
    const syncFields = () => {
      const nextFields = new Set(group.children);
      for (const field of fields) {
        if (!nextFields.has(field)) resize.unobserve(field);
      }
      for (const field of nextFields) {
        if (!fields.has(field)) resize.observe(field);
      }
      fields = nextFields;
      updateSeparators();
    };
    const children = new MutationObserver(syncFields);
    children.observe(group, { childList: true });
    syncFields();
    return () => {
      children.disconnect();
      resize.disconnect();
    };
  }, [visible]);

  return (
    <>
    <div className="agent-status-bar" ref={barRef} onMouseDown={preserveFocusOnStatusClick}>
      <div className="agent-status-fields">
        <span className="agent-status-state">
          <span className={'agent-status-dot ' + (isExecutionActive ? 'running' : 'idle')}>{'●'}</span>
          <span className="agent-status-label">{statusLabel}</span>
        </span>
        <span className="agent-status-seg">{providerLabel(provider)}</span>
        {capabilities && (statusModel || noSelectableModels) ? (
          <button
            type="button"
            tabIndex={-1}
            className="agent-status-seg agent-status-interactive"
            onClick={handleOpenModelPicker}
            aria-disabled={controlsDisabled || noSelectableModels}
            aria-label={statusModel ?? 'Model'}
            aria-description={noSelectableModels ? modelUnavailableText : 'Change model'}
            title={noSelectableModels ? modelUnavailableText : undefined}
          >
            {statusModel ?? 'Model'}{noSelectableModels && <span className="agent-status-seg-label"> · {modelUnavailableText}</span>}
          </button>
        ) : statusModel && <span className="agent-status-seg">{statusModel}</span>}
        {permissionControls.map((control) => {
          const current = control.options.find((option) => option.value === control.currentValue);
          const displayName = current?.displayName ?? control.currentDisplayName ?? control.currentValue;
          if (!displayName) return null;
          return (
            <button
              key={control.key}
              type="button"
              tabIndex={-1}
              className="agent-status-seg agent-status-interactive"
              data-severity={current?.severity ?? 'normal'}
              data-config-key={control.key}
              onClick={() => handleOpenPermissionPicker(control.key)}
              aria-disabled={controlsDisabled}
              aria-description={control.key === 'permissionMode' ? 'Change permission mode' : undefined}
            >
              {control.key === 'permissionMode'
                ? displayName
                : <><span className="agent-status-seg-label">{control.label}: </span>{displayName}</>}
            </button>
          );
        })}
        {capabilities && capabilities.effortLevels.length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            className="agent-status-seg agent-status-interactive"
            data-severity={currentEffortOption?.severity ?? 'normal'}
            onClick={handleOpenEffortPicker}
            aria-disabled={controlsDisabled}
          >
            <span className="agent-status-seg-label">effort: </span>{currentEffortOption?.displayName ?? currentEffort ?? 'Default'}
          </button>
        )}
        {contextUsage && <span className="agent-status-seg" data-severity={contextUsage.severity ?? 'normal'}>{contextUsage.text}</span>}
        {credits && <QuotaStatusSegment segment={credits} />}
        {costUsd !== undefined && (
          <span className="agent-status-seg">${costUsd.toFixed(3)}</span>
        )}
        {numTurns !== undefined && (
          <span className="agent-status-seg">{numTurns} executions</span>
        )}
        {rateLimits.map((seg, i) => (
          <QuotaStatusSegment key={`rl-${i}`} segment={seg} />
        ))}
        {settings.showMemoryUsage && (
          <AgentMemory rollup={processMemorySummary?.tabs[tabId]} />
        )}
      </div>
      <ClearHistoryButton tabId={tabId} tab={tab} visible={visible} focusComposer={focusComposer} />
    </div>
    {control && control.state !== CC.STATE.CONFIRMED && <div className="agent-config-feedback" role="status" data-state={control.state}>
      {control.state === CC.STATE.DEFERRED ? `Waiting for a safe boundary: ${control.key} → ${control.value}`
        : control.state === CC.STATE.APPLYING ? `Applying session setting: ${control.key} → ${control.value}`
        : control.error ?? 'Session configuration was rejected'}
      {control.state === CC.STATE.UNCERTAIN && <>
        {(isExecutionActive || !!tab?.pendingSends.length) && <span>Finish or stop work and cancel queued messages before reconnecting.</span>}
        <button className="agent-reset-btn" disabled={isExecutionActive || !!tab?.pendingSends.length} onClick={() => emitAgent('agent:retryInit', { tabId })}>Reconnect</button>
      </>}
    </div>}
    </>
  );
}
