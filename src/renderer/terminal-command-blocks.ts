import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm';
import { PTY_DATA_SOURCE, SHELL_COMMAND, TERMINAL_COMMAND_LIMIT, type LiveShellState, type PtyDataSource, type TerminalBoundary } from '@shared/terminal-shell-integration';
import { hasCommandControls, isRecallableCommand, TERMINAL_RECALL_MAX_CHARS } from '@shared/terminal-recall';
import { canRecallTerminalCommand, type TerminalCommandText } from './terminal-command-actions';
import {
  captureTerminalEndpoint, commandJumpTarget, compareTerminalCells, readTerminalOutput, resolveTerminalEndpoint, terminalOutputRange,
  type TerminalCell, type TerminalEndpoint,
} from './terminal-command-range';
import { terminalFilenames } from './terminal-file-links';

interface CommandBlock {
  id: number;
  input?: TerminalEndpoint;
  start?: TerminalEndpoint;
  end?: TerminalEndpoint;
  cwd?: string;
  exitCode?: number;
  durationMs?: number;
  submitted?: string;
  decoration?: IDecoration;
  dotMarker?: IMarker;
}

export type TerminalJump = 'previous' | 'next' | 'failure';

/** The command index, parser handlers and decorations belong to the cached xterm. */
export class TerminalCommandBlocks {
  private readonly blocks = new Map<number, CommandBlock>();
  private readonly handlers: IDisposable[];
  private tip?: HTMLDivElement;
  private highlight?: { row: number; viewport: number };
  private pendingLink?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private shellState?: LiveShellState;
  private prompt?: { id: number; typed: string | undefined; submitted: boolean };
  private pendingWrites = 0;
  onOpenActions?: (id: number, origin: HTMLElement) => void;

  constructor(
    private readonly term: Terminal,
    private readonly openFile: (url: string, commandId?: number) => void,
  ) {
    this.handlers = [
      term.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
        const buffer = term.buffer.active;
        if (buffer.type === 'normal' && (mode === 2 || (mode === 0 && buffer.cursorY === 0 && buffer.cursorX === 0))) {
          this.clear();
        }
        return false;
      }),
      term.parser.registerEscHandler({ final: 'c' }, () => {
        this.clear();
        return false;
      }),
      term.buffer.onBufferChange(() => this.hideTip()),
      term.onResize(() => this.refreshDecorations()),
      term.onScroll(() => this.hideTip()),
      term.registerLinkProvider({
        provideLinks: (line, done) => {
          const buffer = term.buffer.active;
          const row = buffer.getLine(line - 1);
          if (!row || !this.interactive()) return done(undefined);
          const links = terminalFilenames(row).map(link => ({
            text: link.text,
            range: { start: { x: link.start + 1, y: line }, end: { x: link.end, y: line } },
            activate: (event: MouseEvent) => {
              if (event.detail > 1 || !this.modifier(event) || !this.interactive()) return;
              const block = this.outputBlockAt({ row: line - 1, column: link.start });
              // Wait for a second press so a selection gesture can cancel activation.
              clearTimeout(this.pendingLink);
              this.pendingLink = setTimeout(() => this.openFile(link.text, block?.id), 300);
            },
          }));
          done(links.length ? links : undefined);
        },
      }),
    ];
  }

  write(data: string, boundaries: readonly TerminalBoundary[] = [], source: PtyDataSource = PTY_DATA_SOURCE.live): void {
    let consumed = 0;
    for (const boundary of boundaries) {
      if (boundary.offset <= consumed || boundary.offset > data.length) continue;
      this.writeChunk(data.slice(consumed, boundary.offset), () => this.mark(boundary, source));
      consumed = boundary.offset;
    }
    if (consumed < data.length) this.writeChunk(data.slice(consumed));
  }

  private writeChunk(data: string, parsed?: () => void) {
    this.pendingWrites++;
    this.term.write(data, () => {
      this.pendingWrites--;
      parsed?.();
    });
  }

  updateShellState(state: LiveShellState): void {
    this.shellState = state;
  }

  currentDirectory(): string | undefined {
    return this.shellState?.cwd;
  }

  recordInput(data: string): void {
    const prompt = this.prompt;
    if (!prompt || prompt.submitted || !data) return;
    if (data === '\r' || data === '\n') {
      prompt.submitted = true;
      return;
    }
    const candidate = prompt.typed === undefined ? undefined : prompt.typed + data;
    prompt.typed = candidate !== undefined && candidate.length <= TERMINAL_RECALL_MAX_CHARS
      && !hasCommandControls(data) ? candidate : undefined;
  }

  commandText(id: number): TerminalCommandText | undefined {
    const block = this.blocks.get(id);
    if (!block?.end || block.exitCode === undefined) return undefined;
    return {
      command: this.commandLine(block), output: this.output(id), exitCode: block.exitCode, durationMs: block.durationMs, cwd: block.cwd,
    };
  }

  recall(id: number): { promptId: number; command: string } | undefined {
    const block = this.blocks.get(id);
    const prompt = this.prompt;
    if (!block || !prompt || this.pendingWrites || this.shellState?.phase !== 'input') return undefined;
    const buffer = this.term.buffer.active;
    const anchor = this.anchor(this.blocks.get(prompt.id) ?? { id: prompt.id });
    const empty = !prompt.submitted && prompt.typed === '' && !!anchor
      && anchor.row === buffer.baseY + buffer.cursorY && anchor.column === buffer.cursorX;
    const command = this.commandText(id)?.command;
    if (!canRecallTerminalCommand(command, {
      complete: !!this.range(block) && command === block.submitted,
      interactive: this.interactive(),
      empty,
    })) return undefined;
    return { promptId: prompt.id, command };
  }

  focusPrompt(): void {
    this.term.scrollToBottom();
    this.term.focus();
  }

  jump(direction: TerminalJump): void {
    if (!this.interactive()) return;
    const buffer = this.term.buffer.active;
    const row = this.highlight?.viewport === buffer.viewportY ? this.highlight.row
      : buffer.viewportY === buffer.baseY ? buffer.baseY + buffer.cursorY : buffer.viewportY;
    const lines = [...this.blocks.values()].flatMap(block => {
      if (!block.end) return [];
      const anchor = this.anchor(block);
      return anchor ? [{ row: anchor.row, failed: block.exitCode !== undefined && block.exitCode !== 0 }] : [];
    });
    const target = commandJumpTarget(lines, row, direction);
    if (target === undefined) return;
    this.term.scrollToLine(target);
    this.highlight = { row: target, viewport: this.term.buffer.active.viewportY };
    for (const block of this.blocks.values()) {
      block.decoration?.element?.classList.toggle('terminal-command-current', this.anchor(block)?.row === target);
    }
  }

  selectByClick(event: MouseEvent): void {
    if (event.detail > 1) clearTimeout(this.pendingLink);
    if (event.button !== 0 || event.detail !== 3 || !this.modifier(event) || !this.interactive()) return;
    const screen = this.term.element?.querySelector('.xterm-screen');
    const rect = screen?.getBoundingClientRect();
    if (!rect?.width || !rect.height || event.clientX < rect.left || event.clientX >= rect.right
      || event.clientY < rect.top || event.clientY >= rect.bottom) return;
    const cell = {
      column: Math.floor((event.clientX - rect.left) * this.term.cols / rect.width),
      row: this.term.buffer.active.viewportY + Math.floor((event.clientY - rect.top) * this.term.rows / rect.height),
    };
    const block = this.outputBlockAt(cell);
    const range = block && this.range(block);
    if (!range) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const length = (range.end.row - range.start.row) * this.term.cols + range.end.column - range.start.column;
    if (length > 0) this.term.select(range.start.column, range.start.row, length);
  }

  output(id: number): string | undefined {
    const block = this.blocks.get(id);
    const range = block && this.range(block);
    return range && readTerminalOutput(this.term.buffer.normal, range);
  }

  refreshDecorations(): void {
    this.hideTip();
    this.highlight = undefined;
    for (const block of this.blocks.values()) {
      block.decoration?.dispose();
      block.dotMarker?.dispose();
      if (block.end) this.decorate(block);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
    for (const handler of this.handlers) handler.dispose();
    this.tip?.remove();
  }

  hideOverlays(): void {
    clearTimeout(this.pendingLink);
    this.hideTip();
  }

  private mark(boundary: TerminalBoundary, source: PtyDataSource): void {
    if (this.disposed || this.term.buffer.active.type !== 'normal') return;
    const existing = this.blocks.get(boundary.id);
    if ((boundary.kind === SHELL_COMMAND.input && existing)
      || (boundary.kind === SHELL_COMMAND.start && (existing?.start || existing?.end))
      || (boundary.kind === SHELL_COMMAND.end && existing?.end)) return;
    const point = captureTerminalEndpoint(this.term);
    if (!point) return;
    const block = existing ?? { id: boundary.id };
    if (boundary.kind === SHELL_COMMAND.input) {
      block.input = point;
      block.cwd = boundary.cwd;
      if (source === PTY_DATA_SOURCE.live) this.prompt = { id: block.id, typed: '', submitted: false };
    } else if (boundary.kind === SHELL_COMMAND.start) {
      block.start = point;
      if (source === PTY_DATA_SOURCE.live && this.prompt?.id === block.id) {
        const visible = this.commandLine(block);
        if (this.prompt.submitted && visible && visible === this.prompt.typed && isRecallableCommand(visible)) {
          block.submitted = visible;
        }
        this.prompt = undefined;
      }
    } else {
      block.end = point;
      if (source === PTY_DATA_SOURCE.live && this.prompt?.id === block.id) this.prompt = undefined;
      block.exitCode = boundary.exitCode;
      block.durationMs = boundary.durationMs;
      this.decorate(block);
    }
    if (!existing) this.blocks.set(boundary.id, block);
    if (this.blocks.size > TERMINAL_COMMAND_LIMIT) {
      const old = this.blocks.values().next().value;
      if (old) {
        this.release(old);
        this.blocks.delete(old.id);
      }
    }
  }

  private anchor(block: CommandBlock): TerminalCell | undefined {
    const buffer = this.term.buffer.normal;
    return resolveTerminalEndpoint(buffer, this.term.cols, block.input)
      ?? resolveTerminalEndpoint(buffer, this.term.cols, block.start);
  }

  private range(block: CommandBlock) {
    return terminalOutputRange(this.term.buffer.normal, this.term.cols, block.start, block.end);
  }

  private commandLine(block: CommandBlock): string | undefined {
    const buffer = this.term.buffer.normal;
    const range = terminalOutputRange(buffer, this.term.cols, block.input, block.start);
    return (range && readTerminalOutput(buffer, range)?.replace(/\n$/, '')) || undefined;
  }

  private outputBlockAt(point: TerminalCell): CommandBlock | undefined {
    for (const block of this.blocks.values()) {
      const range = this.range(block);
      if (range && compareTerminalCells(range.start, point) <= 0 && compareTerminalCells(point, range.end) < 0) return block;
    }
    return undefined;
  }

  private decorate(block: CommandBlock) {
    const buffer = this.term.buffer.active;
    const anchor = this.anchor(block);
    if (buffer.type !== 'normal' || !anchor || block.exitCode === undefined) return;
    const marker = this.term.registerMarker(anchor.row - buffer.baseY - buffer.cursorY);
    if (!marker) return;
    const failed = block.exitCode !== 0;
    block.dotMarker = marker;
    const decoration = this.term.registerDecoration({
      marker, x: 0, layer: 'top',
      ...(failed && { overviewRulerOptions: { color: this.term.options.theme?.red ?? '#f38ba8', position: 'full' } }),
    });
    block.decoration = decoration;
    decoration?.onRender(element => {
      if (element.classList.contains('terminal-command-decoration')) return;
      element.classList.add('terminal-command-decoration');
      element.dataset.exitCode = String(block.exitCode);
      element.tabIndex = 0;
      element.setAttribute('role', 'button');
      element.setAttribute('aria-label', `Command actions, exit ${block.exitCode}`);
      element.setAttribute('aria-haspopup', 'dialog');
      element.classList.toggle('terminal-command-failed', failed);
      element.classList.toggle('terminal-command-current', marker.line === this.highlight?.row);
      element.addEventListener('pointerenter', () => { if (this.interactive()) this.showTip(element, block); });
      element.addEventListener('pointerleave', () => this.hideTip());
      const open = (event: Event) => {
        if (!this.interactive()) return;
        event.preventDefault();
        event.stopPropagation();
        this.hideTip();
        this.onOpenActions?.(block.id, element);
      };
      element.addEventListener('click', open);
      element.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') open(event);
      });
    });
    decoration?.onDispose(() => this.hideTip());
  }

  private interactive(): boolean {
    return this.term.buffer.active.type === 'normal' && this.term.modes.mouseTrackingMode === 'none';
  }

  private modifier(event: MouseEvent): boolean {
    return navigator.platform.toUpperCase().includes('MAC') ? event.metaKey : event.ctrlKey;
  }

  private showTip(element: HTMLElement, block: CommandBlock) {
    const tip = this.tip ?? document.createElement('div');
    if (!this.tip) {
      this.tip = tip;
      tip.className = 'terminal-command-tooltip';
      tip.setAttribute('role', 'tooltip');
      document.body.append(tip);
    }
    const duration = block.durationMs === undefined ? 'Time unavailable' : `${(block.durationMs / 1000).toFixed(2)} s`;
    tip.textContent = [`Exit ${block.exitCode}`, duration, block.cwd, this.range(block) ? undefined : 'Output incomplete']
      .filter(Boolean).join(' · ');
    const rect = element.getBoundingClientRect();
    tip.hidden = false;
    tip.style.left = `${Math.max(4, Math.min(rect.right + 6, window.innerWidth - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.max(4, Math.min(rect.top, window.innerHeight - tip.offsetHeight - 4))}px`;
  }

  private hideTip() {
    if (this.tip) this.tip.hidden = true;
  }

  private release(block: CommandBlock) {
    block.decoration?.dispose();
    block.dotMarker?.dispose();
    block.input?.marker.dispose();
    block.start?.marker.dispose();
    block.end?.marker.dispose();
  }

  private clear() {
    this.hideOverlays();
    this.prompt = undefined;
    this.highlight = undefined;
    for (const block of this.blocks.values()) this.release(block);
    this.blocks.clear();
  }
}
