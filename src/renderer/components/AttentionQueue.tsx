import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { OPEN_SHELF_MODAL_SURFACE } from '@shared/shelf-modal';
import type { AttentionBlocker, AttentionItem } from '@shared/attention';
import { LINK_OPEN } from '@shared/link-open-intent';
import {
  bindAttention, getAttention, localAttentionTarget, moveAttentionSelection, refreshAttention, subscribeAttention,
} from '../attention-queue';
import {
  getActiveProjectId, getProjectById, getProjectIndexById, getUiSliceSnapshot,
  setActiveProjectById, setActiveTab, toggleRightSidebar, useStoreSelector,
} from '../store';
import { dismissOnBackdrop, dismissOnEscape, hasRendererOverlay } from '../utils/renderer-overlay';
import { workspaceControl } from '../utils/workspace-controls';
import { tooltipWithShortcut } from '../utils/format-keybinding';
import { ShelfModalSurface } from './ShelfModalSurface';
import { getDetachedProjects } from '../project-window-state';
import { decideCommandPickerKey } from './CommandPicker';
import { ATTENTION_SURFACE, TOGGLE_ATTENTION_EVENT, AUTOPILOT_OWNER_ATTRIBUTES } from '../attention-navigation';

const labels: Record<AttentionItem['kind'], string> = {
  authorization: '授權', permission: '權限', picker: '提問', worker: 'Autopilot', reconnect: '斷線',
};

function findByAttribute<T extends HTMLElement>(root: ParentNode, attribute: string, value: string) {
  return root.querySelector<T>(`[${attribute}="${CSS.escape(value)}"]`);
}

function reveal(toggle: HTMLButtonElement | null) {
  if (toggle?.getAttribute('aria-expanded') === 'false') flushSync(() => toggle.click());
}

function focusDestination(item: AttentionBlocker) {
  if (item.kind === 'authorization') return;
  const { destination } = item;
  let target: HTMLElement | null | undefined;
  if ('tabId' in destination) {
    if (getActiveProjectId() !== item.projectId) return;
    const pane = findByAttribute<HTMLElement>(document, LINK_OPEN.viewAttribute, destination.tabId);
    if (!pane?.getClientRects().length) return;
    const selector = {
      permission: '.agent-permission:not(.picker-panel)',
      picker: '.picker-panel',
      reconnect: '.agent-reconnect-action',
      worker: '.agent-conn-btn, .agent-reconnect-action, .agent-permission, .agent-auth-pane button, .agent-textarea',
    }[item.kind];
    target = Array.from(pane.querySelectorAll<HTMLElement>(selector))
      .find(element => element.getClientRects().length > 0 && !element.matches(':disabled'));
    if (!target && item.kind === 'worker') target = pane.querySelector<HTMLElement>('.agent-messages');
  } else {
    const sidebar = document.querySelector('.autopilot-sidebar-body');
    if (!sidebar) return;
    const panel = sidebar.querySelector(`[${AUTOPILOT_OWNER_ATTRIBUTES.project}="${CSS.escape(destination.parent.projectId)}"][${AUTOPILOT_OWNER_ATTRIBUTES.view}="${CSS.escape(destination.parent.agentViewId)}"]`);
    const row = panel && findByAttribute<HTMLElement>(panel, 'data-delegation-id', destination.delegationId);
    if (!row) return;
    reveal(panel.querySelector<HTMLButtonElement>('.autopilot-list-toggle'));
    const toggle = row.querySelector<HTMLButtonElement>('.autopilot-worker-toggle');
    reveal(toggle);
    target = toggle;
  }
  if (target?.getClientRects().length) {
    target.scrollIntoView({ block: 'nearest' });
    target.focus({ preventScroll: true });
  }
}

function showDestination(item: AttentionBlocker) {
  const { destination } = item;
  if (item.kind === 'authorization') {
    if (getDetachedProjects().includes(item.projectId) || !getProjectById(item.projectId)) return;
    setActiveProjectById(item.projectId);
    const tabIndex = getProjectById(item.projectId)?.tabs.findIndex(tab => tab.id === item.destination.tabId) ?? -1;
    if (tabIndex >= 0) setActiveTab(getProjectIndexById(item.projectId), tabIndex);
    return;
  }
  if (!('tabId' in destination)) {
    if (!getUiSliceSnapshot().autopilotVisible) toggleRightSidebar('autopilot');
    return;
  }
  const project = getProjectById(item.projectId);
  const tabIndex = project?.tabs.findIndex(tab => tab.id === destination.tabId) ?? -1;
  if (!project || tabIndex < 0) return;
  setActiveProjectById(item.projectId);
  if (project.splitTabId !== destination.tabId) setActiveTab(getProjectIndexById(item.projectId), tabIndex);
}

export function AttentionQueue({ isMac }: { isMac: boolean }) {
  const items = useSyncExternalStore(subscribeAttention, getAttention);
  const shortcut = useStoreSelector(state => state.settings.keybindings.toggleAttentionQueue);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open]);
  const [selection, setSelection] = useState<number | null>(null);
  const selectionId = items.some(item => item.occurrence === selection) ? selection : null;
  const heldEnter = useRef<string | null>(null);
  const frame = useRef<number>(0);
  const activeRow = useRef<HTMLButtonElement>(null);

  useLayoutEffect(bindAttention, []);
  useLayoutEffect(() => {
    const guard = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || heldEnter.current !== event.code) return;
      if (event.type === 'keyup' || !event.repeat) {
        heldEnter.current = null;
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', guard, true);
    window.addEventListener('keyup', guard, true);
    return () => {
      window.removeEventListener('keydown', guard, true);
      window.removeEventListener('keyup', guard, true);
      cancelAnimationFrame(frame.current);
    };
  }, []);

  function toggle() {
    const modal = document.querySelector(OPEN_SHELF_MODAL_SURFACE);
    if (modal?.classList.contains(ATTENTION_SURFACE)) {
      setOpen(false);
    } else if (!hasRendererOverlay() && !getUiSliceSnapshot().appExitPreparing) {
      refreshAttention();
      setSelection(getAttention()[0]?.occurrence ?? null);
      setOpen(true);
    }
  }
  useEffect(() => {
    window.addEventListener(TOGGLE_ATTENTION_EVENT, toggle);
    return () => window.removeEventListener(TOGGLE_ATTENTION_EVENT, toggle);
  }, []);

  useLayoutEffect(() => { activeRow.current?.scrollIntoView({ block: 'nearest' }); }, [open, selectionId]);

  useLayoutEffect(() => {
    const api = window.shelfApi.attention;
    function currentTarget(item: AttentionItem) {
      if (getUiSliceSnapshot().appExitPreparing) return;
      const modal = document.querySelector(OPEN_SHELF_MODAL_SURFACE);
      if (!modal?.classList.contains(ATTENTION_SURFACE) && hasRendererOverlay()) return;
      return localAttentionTarget(item);
    }
    return api.onNavigate((requestId, item, enterCode) => {
      if (enterCode !== undefined) heldEnter.current = enterCode;
      refreshAttention();
      void api.confirmJump(requestId, !!currentTarget(item)).then(accepted => {
        const target = accepted && currentTarget(item);
        if (!target) return;
        flushSync(() => {
          setOpen(false);
          showDestination(target);
        });
        // Composer and terminal visibility effects focus on the first frame.
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          frame.current = requestAnimationFrame(() => {
            const current = localAttentionTarget(item);
            if (current && !hasRendererOverlay()) focusDestination(current);
          });
        });
      }).catch(error => console.error('[attention] Could not confirm navigation', error));
    });
  }, []);

  const close = () => setOpen(false);
  const jump = (occurrence: number | null, enterCode?: string) => {
    if (occurrence === null || !getAttention().some(item => item.occurrence === occurrence)) return;
    refreshAttention();
    if (enterCode !== undefined) heldEnter.current = enterCode;
    void window.shelfApi.attention.jump(occurrence, enterCode).then(accepted => {
      if (accepted) close();
    }).catch(error => console.error('[attention] Could not navigate', error));
  };

  return <>
    {items.length > 0 && <button type="button" {...workspaceControl}
      className="right-tab-btn attention-queue-entry" tabIndex={-1} aria-haspopup="dialog"
      title={tooltipWithShortcut('待處理清單', shortcut, isMac)}
      onMouseDown={event => { if (event.button === 0) event.preventDefault(); }} onClick={toggle}>
      {items.length} 待處理
    </button>}
    {open && <ShelfModalSurface label="待處理清單" className={ATTENTION_SURFACE}
      initialFocus=".attention-queue" dismiss={close}>
      <div className="command-picker-overlay" onMouseDown={event => dismissOnBackdrop(event, close)}>
        <div className="command-picker attention-queue" tabIndex={-1} onKeyDown={event => {
          const action = decideCommandPickerKey(event.key, event.nativeEvent.isComposing);
          if (action === 'none') return;
          if (action === 'close') {
            dismissOnEscape(event, close);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (action === 'execute') {
            if (!event.repeat) jump(selectionId, event.code);
          } else {
            setSelection(moveAttentionSelection(getAttention(), selectionId, action === 'up' ? -1 : 1));
          }
        }}>
          <header className="attention-queue-heading">
            <strong>待處理焦點（{items.length}）</strong>
          </header>
          <div className="command-picker-list">
            {items.length === 0 && <div className="command-picker-empty" role="status">目前沒有待處理項目</div>}
            {items.map(item => {
              const selected = item.occurrence === selectionId;
              return <button type="button" key={item.occurrence} tabIndex={-1}
                ref={selected ? activeRow : undefined} aria-current={selected || undefined}
                className={`command-picker-item attention-queue-row${selected ? ' selected' : ''}`}
                onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
                onMouseMove={event => { if (event.movementX || event.movementY) setSelection(item.occurrence); }}
                onClick={() => jump(item.occurrence)}>
                <span className="attention-queue-copy">
                  <span className="command-picker-label">
                    <span className={`attention-queue-kind ${item.kind}`}>{labels[item.kind]}</span>
                    {item.title}
                  </span>
                  <span className="command-picker-cmd">{item.kind === 'authorization' ? `${item.detail} · 剩餘 ${Math.max(0, Math.ceil((item.expiresAt - now) / 1_000))} 秒` : item.detail}</span>
                </span>
              </button>;
            })}
          </div>
          <footer className="attention-queue-hint">
            <span><kbd>↑</kbd><kbd>↓</kbd> 選取 · <kbd>Enter</kbd> 跳轉</span>
            <span><kbd>Esc</kbd> 關閉</span>
          </footer>
        </div>
      </div>
    </ShelfModalSurface>}
  </>;
}
