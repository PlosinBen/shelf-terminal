import { ShellOscStream } from '@shared/shell-osc-stream';
import {
  parseShellCommand, inspectShellCwd, PTY_DATA_SOURCE, SHELL_COMMAND, SHELL_OSC,
  type LiveShellState, type PtyDataSource, type ShellCwdRejection, type ShellCwdTarget, type TerminalBoundary,
} from '@shared/terminal-shell-integration';

export type TerminalOscRejection = ShellCwdRejection | 'missing-target' | 'aid-mismatch';

/** One tracker per live shell attempt. This parser never drives initialization. */
export class TerminalLiveState {
  private readonly stream = new ShellOscStream();
  private state: LiveShellState = { phase: 'waiting', timing: 'unavailable' };
  private alternate = false;
  private pendingCwd?: string | null;
  private commandId?: number;

  constructor(
    private readonly target: ShellCwdTarget | undefined,
    private readonly aid: string,
    private readonly canTime: boolean,
    private readonly publish: (state: LiveShellState) => void,
    private readonly now = () => performance.now(),
    private readonly nextId?: () => number,
    private readonly onRejection?: (reason: TerminalOscRejection) => void,
  ) {}

  snapshot(): LiveShellState {
    return this.state;
  }

  recallPromptId(): number | undefined {
    return this.canTime && !this.alternate && this.state.phase === 'input' ? this.commandId : undefined;
  }

  end(): void {
    this.update({ phase: 'unavailable', timing: 'unavailable' });
  }

  accept(data: string, source: PtyDataSource): TerminalBoundary[] {
    const boundaries: TerminalBoundary[] = [];
    if (source !== PTY_DATA_SOURCE.live || this.state.phase === 'unavailable') return boundaries;
    this.stream.push(data, {
      osc: (code, body, offset) => {
        const boundary = this.osc(code, body, offset);
        if (boundary) boundaries.push(boundary);
      },
      alternateScreen: active => {
        this.alternate = active;
        if (active && this.state.startedAt !== undefined) this.update({ ...this.state, startedAt: undefined });
      },
    });
    return boundaries;
  }

  private osc(code: string, body: string, offset: number): TerminalBoundary | undefined {
    if (this.alternate || this.state.phase === 'unavailable') return;
    const phase = this.state.phase;
    if (code === SHELL_OSC.cwd) {
      if (phase === 'prompt' && this.pendingCwd === undefined) {
        const result = this.target
          ? inspectShellCwd(body, this.target)
          : { ok: false, reason: 'missing-target' } as const;
        this.pendingCwd = result.ok ? result.cwd : null;
        if (!result.ok) this.onRejection?.(result.reason);
      }
      return;
    }
    const marker = parseShellCommand(body);
    if (!marker) return;
    if (marker.aid !== this.aid) {
      this.onRejection?.('aid-mismatch');
      return;
    }
    switch (marker.kind) {
      case SHELL_COMMAND.prompt:
        if (phase === 'waiting') {
          this.pendingCwd = undefined;
          this.update({ ...this.state, phase: 'prompt' });
        }
        break;
      case SHELL_COMMAND.input:
        if (phase === 'prompt') {
          const cwd = this.pendingCwd ?? undefined;
          this.update({ ...this.state, phase: 'input', cwd });
          this.commandId = this.nextId?.();
          if (this.commandId !== undefined) return { kind: marker.kind, offset, id: this.commandId, cwd };
        }
        break;
      case SHELL_COMMAND.start:
        if (phase === 'input' && this.canTime) {
          this.update({ ...this.state, phase: 'running', timing: 'command-start', startedAt: this.now() });
          if (this.commandId !== undefined) return { kind: marker.kind, offset, id: this.commandId };
        }
        break;
      case SHELL_COMMAND.end: {
        if (phase === 'waiting') break;
        const { startedAt } = this.state;
        const lastCommand = phase === 'running' && startedAt !== undefined && marker.exitCode !== undefined
          ? { startedAt, endedAt: this.now(), exitCode: marker.exitCode }
          : undefined;
        this.update({
          ...this.state, phase: 'waiting', startedAt: undefined, lastExitCode: marker.exitCode, lastCommand,
        });
        const id = this.commandId;
        this.commandId = undefined;
        if (id !== undefined) return {
          kind: marker.kind, offset, id, exitCode: marker.exitCode,
          durationMs: lastCommand && lastCommand.endedAt - lastCommand.startedAt,
        };
        break;
      }
    }
  }

  private update(state: LiveShellState): void {
    this.state = state;
    this.publish(state);
  }
}
