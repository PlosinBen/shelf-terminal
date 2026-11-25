import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentMessage } from '../AgentMessage';
import { AgentDisplayContext } from './AgentDisplayContext';
import { AgentInputSourceHeader } from './AgentInputSourceHeader';
import { buildMessageTimeline, useAgentTab } from '../../agentTabStore';
import { emitAgent } from '../../events';
import { useStore } from '../../store';
import { nextForceFollow } from './scroll-follow';
import { DEFAULT_AGENT_MESSAGE_GAP } from '@shared/defaults';

interface Props {
  tabId: string;
  visible: boolean;
}

/**
 * Complete, self-contained agent message-history component.
 *
 * Subscribes to its own per-tab store slice (messages / isExecutionActive /
 * pendingSends / initStatus) so input keystrokes elsewhere don't re-render
 * the timeline (agent-ui#4), owns its scroll-position intent, and renders
 * the entire message area: init/empty/failed pane, the linear timeline, the
 * streaming spinner, queued-message chips, and the jump-to-bottom FAB.
 *
 * Display prefs flow to `AgentMessage` children via `AgentDisplayContext`
 * (the list owns the config; messages don't reach into the global store).
 */
export function MessageList({ tabId, visible }: Props) {
  const tab = useAgentTab(tabId);
  const { settings } = useStore();

  const messages = tab?.messages ?? [];
  const isExecutionActive = tab?.isExecutionActive ?? false;
  const pendingSends = tab?.pendingSends ?? [];
  const initStatus = tab?.initStatus ?? 'starting';
  const agentDisplay = useMemo(() => ({ ...settings.agentDisplay, commandPreviewLines: settings.commandPreviewLines }),
    [settings.agentDisplay, settings.commandPreviewLines]);
  const messageGap = settings.agentMessageGap ?? DEFAULT_AGENT_MESSAGE_GAP;

  const timeline = useMemo(() => buildMessageTimeline(messages), [messages]);

  const listRef = useRef<HTMLDivElement>(null);
  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);
  // User intent to "stick to the bottom". Updated only by user-driven scroll
  // inputs; programmatic scrolls honour intent, not geometry. Ref is source of
  // truth (read by effects without re-render); FAB visibility mirrors it.
  const followBottomRef = useRef(true);
  const [showJumpFab, setShowJumpFab] = useState(false);
  const setFollow = useCallback((follow: boolean) => {
    followBottomRef.current = follow;
    setShowJumpFab((prev) => (prev === !follow ? prev : !follow));
  }, []);

  // A locally-sent (or bridge-mirrored) prompt appends a user message at the
  // tail → re-engage bottom-follow even if the user had scrolled up. Derived
  // from our own slice (replaces the old agent:scrollToBottom bus nudge); the
  // actual scroll is done by the auto-follow effect below once it re-renders.
  const tailUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const { tailUserId, force } = nextForceFollow(tailUserIdRef.current, messages);
    tailUserIdRef.current = tailUserId;
    if (force) setFollow(true);
  }, [messages, setFollow]);

  // Track user-driven scroll inputs (UP = stop following; DOWN = catch up if
  // already at bottom, checked in rAF since scrollTop hasn't settled).
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const isAtBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    const recomputeFromGeometry = () => {
      requestAnimationFrame(() => setFollow(isAtBottom()));
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) setFollow(false);
      else if (e.deltaY > 0) recomputeFromGeometry();
    };
    let touchStartY = 0;
    const onTouchStart = (e: TouchEvent) => { touchStartY = e.touches[0]?.clientY ?? 0; };
    const onTouchMove = (e: TouchEvent) => {
      const dy = (e.touches[0]?.clientY ?? 0) - touchStartY;
      if (dy > 4) setFollow(false);
      else if (dy < -4) recomputeFromGeometry();
    };
    const onKey = (e: KeyboardEvent) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) setFollow(false);
      else if (['ArrowDown', 'PageDown', 'End', ' '].includes(e.key)) recomputeFromGeometry();
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('keydown', onKey);
    };
  }, [setFollow]);

  // Auto-follow new content. Reads intent only.
  useEffect(() => {
    if (followBottomRef.current) {
      scrollToBottom('smooth');
    }
    // Deps: messages (new bubble / chunk / upsert), isExecutionActive (spinner flip),
    // pendingSends (queued chip below the timeline).
  }, [messages, isExecutionActive, pendingSends, scrollToBottom]);

  // Catch up when becoming visible or changing spacing, honoring reading intent.
  useEffect(() => {
    if (!visible) return;
    if (!followBottomRef.current) return;
    requestAnimationFrame(() => {
      scrollToBottom('auto');
    });
  }, [visible, messageGap, scrollToBottom]);

  const hasVisibleStreaming = messages.some((m) => {
    if (m.type === 'reply' && m.streaming) return true;
    if (m.type === 'fold_text' && m.streaming) return true;
    return false;
  });
  // Spinner shows during the gap between execution-start and first visible chunk.
  // "Busy" includes a non-empty queue so the spinner stays up across the brief
  // inter-execution idle while the server drains queued sends (no flicker).
  const busy = isExecutionActive || pendingSends.length > 0;
  const showSpinner = busy && !hasVisibleStreaming && messages.length > 0;

  return (
    <AgentDisplayContext.Provider value={agentDisplay}>
      <div className="agent-messages" ref={listRef}
        style={{ '--agent-message-gap': `${messageGap}px` } as React.CSSProperties}>
        {/* 'starting' has no in-list pane — ConnectionOverlay covers the whole
            pane with a spinner + phase text (see ConnectionOverlay). */}
        {initStatus === 'ready' && messages.length === 0 && !isExecutionActive && (
          <div className="agent-empty">Send a message to start</div>
        )}

        {timeline.topLevel.map((msg) => (
          <AgentMessage key={msg.id} message={msg} nested={timeline.children[msg.id]} />
        ))}

        {showSpinner && (
          <div className="agent-loading">
            <span className="agent-loading-spinner" />
            <span className="agent-loading-text">Agent is running... {tab?.runningDetail && `${tab.runningDetail} · `}(Esc to stop)</span>
          </div>
        )}

        {pendingSends.map((p) => (
          <div key={p.clientMsgId} className="agent-msg agent-msg-user agent-msg-queued">
            <div className="agent-queued-content">
              <AgentInputSourceHeader source={p.inputMessage?.source} />
              <div className="agent-msg-content">{p.content}</div>
            </div>
            <span className="agent-queued-label">{p.cancelling ? 'cancelling…' : 'queued'}</span>
            <button
              className="agent-queued-cancel"
              onClick={() => {
                emitAgent('agent:cancelQueued', { tabId, clientMsgId: p.clientMsgId });
              }}
              title="Cancel"
              disabled={p.cancelling}
            >×</button>
          </div>
        ))}

        {showJumpFab && (
          <button
            className="agent-jump-fab"
            onClick={() => {
              setFollow(true);
              scrollToBottom('smooth');
            }}
            title="Jump to latest"
            aria-label="Jump to latest"
          >
            ↓
          </button>
        )}
      </div>
    </AgentDisplayContext.Provider>
  );
}
