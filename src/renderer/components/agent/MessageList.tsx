import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AgentMessage, UserMessageContent } from '../AgentMessage';
import { AgentDisplayContext } from './AgentDisplayContext';
import { buildMessageTimeline, useAgentTab, type AgentTabState } from '../../agentTabStore';
import { emitAgent } from '../../events';
import { useStoreSelector } from '../../store';
import { nextForceFollow } from './scroll-follow';
import { DEFAULT_AGENT_MESSAGE_GAP } from '@shared/defaults';

interface Props {
  tabId: string;
  visible: boolean;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}

const EMPTY_MESSAGES: AgentTabState['messages'] = [];
const EMPTY_PENDING_SENDS: AgentTabState['pendingSends'] = [];
const BOTTOM_TOLERANCE_PX = 8;
const OUTPUT_WAIT_THRESHOLD_MS = 30_000;

function RunningIndicator({ since, detail }: { since: number | null; detail: string | null }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useLayoutEffect(() => {
    if (since === null || detail) {
      setElapsedSeconds(0);
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const elapsed = performance.now() - since;
      setElapsedSeconds(elapsed >= OUTPUT_WAIT_THRESHOLD_MS ? Math.floor(elapsed / 1_000) : 0);
      const next = Math.max(OUTPUT_WAIT_THRESHOLD_MS, (Math.floor(elapsed / 1_000) + 1) * 1_000);
      timer = setTimeout(tick, next - elapsed);
    };
    tick();
    return () => clearTimeout(timer);
  }, [since, detail]);

  const waiting = elapsedSeconds > 0 && !detail;
  const elapsed = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}`;
  return (
    <div className="agent-loading">
      <span className="agent-loading-spinner" />
      <span className="agent-loading-text">
        {waiting ? `Waiting for output · ${elapsed} · ` : 'Agent is running... '}
        {detail && `${detail} · `}(Esc twice to stop)
      </span>
    </div>
  );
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
export const MessageList = React.memo(function MessageList({ tabId, visible, composerRef }: Props) {
  const tab = useAgentTab(tabId);
  const display = useStoreSelector(state => state.settings.agentDisplay);
  const commandPreviewLines = useStoreSelector(state => state.settings.commandPreviewLines);
  const messageGap = useStoreSelector(state => state.settings.agentMessageGap) ?? DEFAULT_AGENT_MESSAGE_GAP;

  const messages = tab?.messages ?? EMPTY_MESSAGES;
  const isExecutionActive = tab?.isExecutionActive ?? false;
  const pendingSends = tab?.pendingSends ?? EMPTY_PENDING_SENDS;
  const initStatus = tab?.initStatus ?? 'starting';
  const agentDisplay = useMemo(() => ({ ...display, commandPreviewLines }), [display, commandPreviewLines]);

  const timeline = useMemo(() => buildMessageTimeline(messages), [messages]);

  const listRef = useRef<HTMLDivElement>(null);
  const focusBeforePress = useRef<HTMLElement | null>(null);
  const lastScrollTopRef = useRef(0);
  const viewportSizeRef = useRef({ width: 0, height: 0 });
  // The ref lets input and scroll events update intent before the next chunk.
  // The button mirrors it for rendering.
  const followBottomRef = useRef(true);
  const [showJumpFab, setShowJumpFab] = useState(false);
  const setFollow = useCallback((follow: boolean) => {
    if (followBottomRef.current === follow) return;
    followBottomRef.current = follow;
    setShowJumpFab(!follow);
  }, []);

  // A locally-sent (or bridge-mirrored) prompt appends a user message at the
  // tail and re-engages follow even if the user had scrolled up.
  const tailUserIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const { tailUserId, force } = nextForceFollow(tailUserIdRef.current, messages);
    tailUserIdRef.current = tailUserId;
    if (force) setFollow(true);
  }, [messages, setFollow]);

  const pauseFollow = useCallback((el: HTMLDivElement) => {
    if (el.scrollHeight > el.clientHeight) setFollow(false);
  }, [setFollow]);

  const pinToBottom = useCallback((el: HTMLDivElement) => {
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  // Pin before paint, including after Jump removes its button from the list.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && visible && followBottomRef.current) pinToBottom(el);
  }, [visible, messages, isExecutionActive, pendingSends, messageGap, showJumpFab, pinToBottom]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !visible) return;
    viewportSizeRef.current = { width: el.clientWidth, height: el.clientHeight };

    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = el;
      const previous = viewportSizeRef.current;
      if (width === previous.width && height === previous.height) return;
      viewportSizeRef.current = { width, height };
      if (height > 0 && followBottomRef.current) pinToBottom(el);
      else lastScrollTopRef.current = el.scrollTop;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, pinToBottom]);

  // "Busy" includes a non-empty queue so the spinner stays up across the brief
  // inter-execution idle while the server drains queued sends (no flicker).
  const showSpinner = initStatus === 'ready' && (isExecutionActive || (pendingSends.length > 0 && messages.length > 0));

  return (
    <AgentDisplayContext.Provider value={agentDisplay}>
      <div className="agent-messages" ref={listRef} tabIndex={-1} role="region" aria-label="Agent messages"
        onMouseDown={event => {
          const active = document.activeElement;
          if (event.button === 0 && !event.currentTarget.contains(active)) {
            focusBeforePress.current = active instanceof HTMLElement
              && (active.matches('input, textarea') || active.isContentEditable) ? active : null;
          }
        }}
        onClick={event => {
          if (event.detail === 0) return;
          const active = document.activeElement;
          if (!window.getSelection()?.isCollapsed) return;
          if (active !== document.body && !event.currentTarget.contains(active)) return;

          // Pointer toggles return to this pane's composer even when the press
          // started outside an editor. Keyboard activation keeps its focus ring.
          const clickedFold = event.target instanceof Element && event.target.closest('button.fold-header');
          const destination = clickedFold ? composerRef.current : focusBeforePress.current;
          if (destination?.isConnected) destination.focus({ preventScroll: true });
        }}
        onScroll={event => {
          const el = event.currentTarget;
          if (!visible || el.clientHeight === 0) return;
          // Chromium can dispatch scroll from reflow before ResizeObserver runs.
          const viewport = viewportSizeRef.current;
          if (el.clientWidth !== viewport.width || el.clientHeight !== viewport.height) return;
          const { scrollTop } = el;
          if (scrollTop === lastScrollTopRef.current) return;
          const movingUp = scrollTop < lastScrollTopRef.current;
          lastScrollTopRef.current = scrollTop;
          // A native scroll animation can deliver a small final step after
          // Jump. While paused, the first small upward step must stay paused.
          const nearBottom = el.scrollHeight - scrollTop - el.clientHeight < BOTTOM_TOLERANCE_PX;
          setFollow(nearBottom && (followBottomRef.current || !movingUp));
        }}
        onWheel={event => {
          if (event.deltaY < 0) pauseFollow(event.currentTarget);
        }}
        onKeyDown={event => {
          if (event.target !== event.currentTarget || event.defaultPrevented) return;
          if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) {
            pauseFollow(event.currentTarget);
          }
        }}
        style={{ '--agent-message-gap': `${messageGap}px` } as React.CSSProperties}>
        {/* 'starting' has no in-list pane — ConnectionOverlay covers the whole
            pane with a spinner + phase text (see ConnectionOverlay). */}
        {initStatus === 'ready' && messages.length === 0 && !isExecutionActive && (
          <div className="agent-empty">Send a message to start</div>
        )}

        {timeline.topLevel.map((msg) => (
          <AgentMessage key={msg.id} message={msg} nested={timeline.children[msg.id]}
            replyImageTabId={initStatus === 'ready' ? tabId : undefined} />
        ))}

        {visible && showSpinner && (
          <RunningIndicator
            since={isExecutionActive ? tab?.outputActivityAt ?? null : null}
            detail={tab?.runningDetail ?? null}
          />
        )}

        {pendingSends.map((p) => (
          <div key={p.clientMsgId} className="agent-msg agent-msg-user agent-msg-queued">
            <div className="agent-queued-content">
              <UserMessageContent {...p} />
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
            onClick={() => setFollow(true)}
            title="Jump to latest"
            aria-label="Jump to latest"
          >
            ↓
          </button>
        )}
      </div>
    </AgentDisplayContext.Provider>
  );
});
