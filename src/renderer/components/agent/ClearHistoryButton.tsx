import { useEffect, useId, useRef, useState } from 'react';
import { clearMessages, peekAgentTab, type AgentTabState } from '../../agentTabStore';
import { moveMenuFocus } from '../../utils/renderer-overlay';

type HistorySnapshot = Pick<AgentTabState, 'sessionId' | 'messages' | 'backgroundTasks'> & { tabId: string };

function disabledReason(tab: AgentTabState | undefined): string | undefined {
  if (tab?.isExecutionActive) return 'Wait for the agent to finish replying.';
  if (tab?.pendingSends.length) return 'Wait for queued messages to finish or cancel them.';
  if (!tab?.messages.length && !tab?.backgroundTasks.length) return 'There is no history to clear.';
}

function confirmationReason(tabId: string, tab: AgentTabState | undefined, snapshot: HistorySnapshot, visible: boolean) {
  if (!visible || !tab || tabId !== snapshot.tabId || tab.sessionId !== snapshot.sessionId) {
    return 'The original Agent View is no longer available.';
  }
  return disabledReason(tab) ?? (
    tab.messages !== snapshot.messages || tab.backgroundTasks !== snapshot.backgroundTasks
      ? 'The history changed. Open Clear History again to review the scope.'
      : undefined
  );
}

export function ClearHistoryButton({ tabId, tab, visible, focusComposer }: {
  tabId: string;
  tab: AgentTabState | undefined;
  visible: boolean;
  focusComposer: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<HistorySnapshot | null>(null);
  const label = useId();
  const description = useId();
  const blocked = disabledReason(tab);
  const confirmationBlocked = snapshot && confirmationReason(tabId, tab, snapshot, visible);

  useEffect(() => {
    if (!visible) dialog.current?.close();
  }, [visible]);

  function open() {
    const current = peekAgentTab(tabId);
    if (!visible || !current || disabledReason(current)) return;
    setSnapshot({
      tabId,
      sessionId: current.sessionId,
      messages: current.messages,
      backgroundTasks: current.backgroundTasks,
    });
    dialog.current?.showModal();
  }

  function confirm() {
    if (!snapshot || confirmationReason(tabId, peekAgentTab(tabId), snapshot, visible)) return;
    dialog.current?.close();
    void clearMessages(snapshot.tabId);
  }

  return <>
    <span className="agent-clear-history-trigger" title={blocked}>
      <button
        className="agent-reset-btn"
        type="button"
        tabIndex={-1}
        aria-haspopup="dialog"
        aria-description={blocked}
        disabled={!!blocked}
        onClick={open}
      >Clear History</button>
    </span>
    <dialog className="worktree-dialog agent-clear-history-dialog" ref={dialog}
      aria-labelledby={label} aria-describedby={description} onClose={() => {
        if (dialog.current?.open) return;
        setSnapshot(null);
        focusComposer();
      }}>
      <div className="settings-header"><span id={label}>Clear history?</span></div>
      <div className="remove-confirm-body" id={description}>
        <div>This clears the messages and background task cards shown in this Agent View, including message history saved locally in Shelf.</div>
        <div>Provider conversation context and your draft will be kept.</div>
        {confirmationBlocked && <div role="status">{confirmationBlocked}</div>}
      </div>
      <form method="dialog" className="project-edit-footer" onKeyDown={moveMenuFocus}>
        <button className="conn-btn conn-btn-cancel" autoFocus>Cancel</button>
        <button className="conn-btn conn-btn-danger" type="button" disabled={!!confirmationBlocked}
          onClick={confirm}>Clear history</button>
      </form>
    </dialog>
  </>;
}
