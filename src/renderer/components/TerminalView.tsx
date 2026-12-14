import { attachTerminalTabs, terminalSetups } from '../project-window-state';
import React, { useRef, useEffect, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
  useStore,
  useTerminalInitPhase,
  markUnread,
  initializeTerminalLifecycle,
  setTerminalInitPhase,
  clearTerminalLifecycle,
} from '../store';
import { getTheme } from '../themes';
import { useAttachmentPaste } from '../hooks/useAttachmentPaste';
import '@xterm/xterm/css/xterm.css';

import { PTY_INIT_PRESENTATION_PHASE, type Connection, type PtyInitPresentationPhase } from '@shared/types';
import type { TerminalPreviewInput } from '@shared/link-open-intent';
import type { PtyDataSource, PtyShellStatePayload, TerminalBoundary } from '@shared/terminal-shell-integration';
import { TerminalCommandBlocks, type TerminalJump } from '../terminal-command-blocks';
import { setTerminalDirectory } from '../terminal-location';
import { TerminalCommandMenu } from './TerminalCommandMenu';

interface Props {
  tabId: string;
  projectId: string;
  cwd: string;
  connection: Connection;
  initScript?: string;
  tabCmd?: string;
  visible: boolean;
  onFilePreview?: (input: TerminalPreviewInput) => void;
}

// Cache xterm instances so they survive re-renders and remounts
interface CachedTerminal {
  term: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  opened: boolean;
  blocks: TerminalCommandBlocks;
  webgl?: WebglAddon;
  webglRetry?: ReturnType<typeof setTimeout>;
}

const terminalCache = new Map<string, CachedTerminal>();

interface TerminalHandlers {
  data(data: string, source: PtyDataSource, boundaries?: readonly TerminalBoundary[]): void;
  state(payload: PtyShellStatePayload): void;
  exit(code: number): void;
  initSent(): void;
  initPhase(phase: PtyInitPresentationPhase): void;
}

const ptyHandlers = new Map<string, TerminalHandlers>();
let unsubscribePty: (() => void)[] = [];

function subscribePty(tabId: string, handlers: TerminalHandlers) {
  ptyHandlers.set(tabId, handlers);
  if (unsubscribePty.length === 0) {
    const pty = window.shelfApi.pty;
    unsubscribePty = [
      pty.onData((id, data, source, boundaries) => ptyHandlers.get(id)?.data(data, source, boundaries)),
      pty.onShellState(payload => ptyHandlers.get(payload.tabId)?.state(payload)),
      pty.onExit((id, code) => ptyHandlers.get(id)?.exit(code)),
      pty.onInitSent(id => ptyHandlers.get(id)?.initSent()),
      pty.onInitPhase((id, phase) => ptyHandlers.get(id)?.initPhase(phase)),
    ];
  }
  return () => {
    if (ptyHandlers.get(tabId) !== handlers) return;
    ptyHandlers.delete(tabId);
    if (ptyHandlers.size === 0) {
      for (const unsubscribe of unsubscribePty) unsubscribe();
      unsubscribePty = [];
    }
  };
}

// Expose the cache to E2E tests — the WebGL renderer paints to canvas so
// `.xterm-rows` is empty in the DOM; tests read the xterm buffer directly
// through this hook instead.
if (typeof window !== 'undefined') {
  (window as unknown as { __shelfTerminalCache__?: typeof terminalCache }).__shelfTerminalCache__ = terminalCache;
}

// POSIX single-quote escape — works for nearly all POSIX shells.
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function getSearchAddon(tabId: string): SearchAddon | null {
  return terminalCache.get(tabId)?.searchAddon ?? null;
}

export function focusTerminal(tabId: string): void {
  terminalCache.get(tabId)?.term.focus();
}

export function fitTerminal(tabId: string): void {
  terminalCache.get(tabId)?.fitAddon.fit();
}

export function terminalJumpForFocus(direction: TerminalJump): (() => void) | null {
  for (const terminal of terminalCache.values()) {
    if (terminal.term.textarea && terminal.term.textarea === document.activeElement
      && terminal.term.textarea.getClientRects().length > 0) {
      return () => terminal.blocks.jump(direction);
    }
  }
  return null;
}

function disposeWebgl(cached: CachedTerminal) {
  clearTimeout(cached.webglRetry);
  cached.webglRetry = undefined;
  const webgl = cached.webgl;
  cached.webgl = undefined;
  webgl?.dispose();
}

function loadWebgl(cached: CachedTerminal, isVisible: () => boolean) {
  if (!isVisible() || cached.webgl || cached.webglRetry !== undefined) return;
  try {
    const webgl = new WebglAddon();
    cached.webgl = webgl;
    webgl.onContextLoss(() => {
      if (cached.webgl !== webgl) return;
      disposeWebgl(cached);
      if (!isVisible()) return;
      cached.webglRetry = setTimeout(() => {
        cached.webglRetry = undefined;
        loadWebgl(cached, isVisible);
      }, 100);
    });
    cached.term.loadAddon(webgl);
  } catch {
    disposeWebgl(cached);
    // WebGL2 not available — DOM renderer is fine
  }
}

export function TerminalView({ tabId, projectId, cwd, connection, initScript, tabCmd, visible, onFilePreview }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const { settings } = useStore();
  const initPhase = useTerminalInitPhase(tabId);
  const theme = getTheme(settings.themeName);
  const [commandMenu, setCommandMenu] = useState<{ id: number; origin: HTMLElement }>();

  useAttachmentPaste(containerRef, {
    connection,
    cwd,
    maxUploadSizeMB: settings.maxUploadSizeMB,
    onUpload: (uploads) => {
      if (uploads.length === 0) return;
      const paths = uploads.map((u) => shellQuote(u.displayPath));
      const data = paths.join(' ');
      terminalCache.get(tabId)?.blocks.recordInput(data);
      window.shelfApi.pty.input(tabId, data);
    },
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    initializeTerminalLifecycle(tabId);

    let cached = terminalCache.get(tabId);
    if (!cached) {
      const term = new Terminal({
        cursorBlink: visibleRef.current,
        fontSize: settings.fontSize,
        fontFamily: settings.fontFamily,
        scrollback: settings.scrollback,
        theme: theme.terminal,
        allowProposedApi: true,
        overviewRuler: { width: 8 },
        ...(navigator.platform.includes('Win') ? { windowsMode: true } as any : {}),
      });
      const fitAddon = new FitAddon();
      const searchAddon = new SearchAddon();
      const unicode11Addon = new Unicode11Addon();
      term.loadAddon(fitAddon);
      term.loadAddon(searchAddon);
      term.loadAddon(unicode11Addon);
      if (settings.unicode11) term.unicode.activeVersion = '11';
      term.loadAddon(new WebLinksAddon());
      const blocks = new TerminalCommandBlocks(term, (url, commandId) => onFilePreview?.({ url, commandId, tabId, projectId }));
      cached = { term, fitAddon, searchAddon, blocks, opened: false };
      terminalCache.set(tabId, cached);
    }

    const { term, fitAddon, blocks } = cached;
    blocks.onOpenActions = (id, origin) => { if (visibleRef.current) setCommandMenu({ id, origin }); };

    if (cached.opened) {
      if (term.element) {
        container.appendChild(term.element);
      }
    } else {
      cached.opened = true;
      term.open(container);
    }

    // Windows/Linux: let browser handle Ctrl+V (paste) and Ctrl+C (copy when selected)
    // App keybindings are already intercepted at capture phase by useKeybindings
    if (!navigator.platform.toUpperCase().includes('MAC')) {
      term.attachCustomKeyEventHandler((e) => {
        if (e.ctrlKey && e.key === 'v') return false;
        if (e.ctrlKey && e.key === 'c' && term.hasSelection()) return false;
        return true;
      });
    }

    if (visibleRef.current) fitAddon.fit();

    // Terminal input → pty
    const onDataDispose = term.onData((data) => {
      blocks.recordInput(data);
      window.shelfApi.pty.input(tabId, data);
    });

    const removePtyHandlers = subscribePty(tabId, {
      data(data, source, boundaries) {
        blocks.write(data, boundaries, source);
        if (!visibleRef.current) markUnread(tabId);
      },
      state({ state }) {
        blocks.updateShellState(state);
        setTerminalDirectory(tabId, state.cwd);
      },
      exit(code) {
        term.write(`\r\n[Process exited with code ${code}]\r\n`);
      },
      initSent() {
        setTerminalInitPhase(tabId, PTY_INIT_PRESENTATION_PHASE.ready);
      },
      initPhase(phase) {
        setTerminalInitPhase(tabId, phase);
      },
    });

    // Subscribe before spawn so even a local NativeRunner cannot publish its
    // ready phase before TerminalView is listening.
    const size = { cols: term.cols, rows: term.rows };
    const setup = attachTerminalTabs.delete(tabId)
      ? window.shelfApi.pty.attach({ projectId, tabId, size })
      : window.shelfApi.pty.spawn({ projectId, tabId, cwd, connection, initScript, tabCmd, size });
    terminalSetups.set(tabId, setup);
    void setup.catch(error => term.write(`\r\n${String(error)}\r\n`)).finally(() => {
      if (terminalSetups.get(tabId) === setup) terminalSetups.delete(tabId);
    });

    // Resize handling
    const onResizeDispose = term.onResize(({ cols, rows }) => {
      window.shelfApi.pty.resize(tabId, cols, rows);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (visibleRef.current) {
        fitAddon.fit();
      }
    });
    resizeObserver.observe(container);
    const selectOutput = (event: MouseEvent) => blocks.selectByClick(event);
    container.addEventListener('mousedown', selectOutput, true);

    return () => {
      blocks.onOpenActions = undefined;
      blocks.hideOverlays();
      onDataDispose.dispose();
      onResizeDispose.dispose();
      removePtyHandlers();
      resizeObserver.disconnect();
      container.removeEventListener('mousedown', selectOutput, true);
    };
  }, [tabId]);

  // Apply settings changes to existing terminals
  useEffect(() => {
    const cached = terminalCache.get(tabId);
    if (cached) {
      cached.term.options.theme = theme.terminal;
      cached.blocks.refreshDecorations();
      cached.term.options.fontSize = settings.fontSize;
      cached.term.options.fontFamily = settings.fontFamily;
      cached.term.options.scrollback = settings.scrollback;
      cached.term.unicode.activeVersion = settings.unicode11 ? '11' : '6';
      if (visibleRef.current) {
        const frame = requestAnimationFrame(() => {
          if (visibleRef.current && terminalCache.get(tabId) === cached) cached.fitAddon.fit();
        });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [settings.themeName, settings.fontSize, settings.fontFamily, settings.scrollback, settings.unicode11, tabId]);

  // Re-fit when visibility changes (double rAF to ensure DOM layout is complete)
  useEffect(() => {
    const cached = terminalCache.get(tabId);
    if (!cached) return;
    cached.term.options.cursorBlink = visible;
    if (!visible) {
      setCommandMenu(undefined);
      return;
    }

    const isVisible = () => visibleRef.current && terminalCache.get(tabId) === cached;
    loadWebgl(cached, isVisible);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!isVisible()) return;
        cached.fitAddon.fit();
        cached.term.refresh(0, cached.term.rows - 1);
        cached.term.focus();
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (terminalCache.get(tabId) === cached) {
        cached.term.options.cursorBlink = false;
        disposeWebgl(cached);
      }
    };
  }, [visible, tabId]);

  const blocks = terminalCache.get(tabId)?.blocks;
  return (
    <>
      <div
        ref={containerRef}
        className="terminal-container"
        style={{ display: visible ? 'block' : 'none' }}
      />
      {initPhase === PTY_INIT_PRESENTATION_PHASE.initializing && visible && (
        <div className="terminal-loading">Loading...</div>
      )}
      {visible && commandMenu && blocks && <TerminalCommandMenu
        {...commandMenu} tabId={tabId} projectId={projectId} projectCwd={cwd} blocks={blocks}
        dismiss={() => setCommandMenu(undefined)}
      />}
    </>
  );
}

// Cleanup when tab is removed
export function disposeTerminal(tabId: string) {
  clearTerminalLifecycle(tabId);
  setTerminalDirectory(tabId);
  const cached = terminalCache.get(tabId);
  if (cached) {
    terminalCache.delete(tabId);
    disposeWebgl(cached);
    cached.blocks.dispose();
    cached.searchAddon.dispose();
    cached.fitAddon.dispose();
    cached.term.dispose();
  }
}
