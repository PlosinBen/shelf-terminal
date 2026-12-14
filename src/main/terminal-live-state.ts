import { ShellOscStream } from '@shared/shell-osc-stream';
import {
  parseShellCommand, parseShellCwd, PTY_DATA_SOURCE, SHELL_COMMAND, SHELL_OSC,
  type LiveShellState, type PtyDataSource, type ShellCwdTarget,
} from '@shared/terminal-shell-integration';

/** One tracker per live shell attempt. This parser never drives initialization. */
export class TerminalLiveState {
  private readonly stream = new ShellOscStream();
  private state: LiveShellState = { phase: 'waiting', timing: 'unavailable' };
  private alternate = false;
  private pendingCwd?: string | null;

  constructor(
    private readonly target: ShellCwdTarget | undefined,
    private readonly aid: string,
    private readonly canTime: boolean,
    private readonly publish: (state: LiveShellState) => void,
    private readonly now = () => performance.now(),
  ) {}

  snapshot(): LiveShellState {
    return this.state;
  }

  end(): void {
    this.update({ phase: 'unavailable', timing: 'unavailable' });
  }

  accept(data: string, source: PtyDataSource): void {
    if (source !== PTY_DATA_SOURCE.live || this.state.phase === 'unavailable') return;
    this.stream.push(data, {
      osc: (code, body) => this.osc(code, body),
      alternateScreen: active => {
        this.alternate = active;
        if (active && this.state.startedAt !== undefined) this.update({ ...this.state, startedAt: undefined });
      },
    });
  }

  private osc(code: string, body: string): void {
    if (this.alternate || this.state.phase === 'unavailable') return;
    const phase = this.state.phase;
    if (code === SHELL_OSC.cwd) {
      if (phase === 'prompt' && this.pendingCwd === undefined) {
        this.pendingCwd = (this.target && parseShellCwd(body, this.target)) ?? null;
      }
      return;
    }
    const marker = parseShellCommand(body);
    if (!marker || marker.aid !== this.aid) return;
    switch (marker.kind) {
      case SHELL_COMMAND.prompt:
        if (phase === 'waiting') {
          this.pendingCwd = undefined;
          this.update({ ...this.state, phase: 'prompt' });
        }
        break;
      case SHELL_COMMAND.input:
        if (phase === 'prompt') this.update({ ...this.state, phase: 'input', cwd: this.pendingCwd ?? undefined });
        break;
      case SHELL_COMMAND.start:
        if (phase === 'input' && this.canTime) {
          this.update({ ...this.state, phase: 'running', timing: 'command-start', startedAt: this.now() });
        }
        break;
      case SHELL_COMMAND.end: {
        if (phase === 'waiting' || (phase === 'running' && marker.exitCode === undefined)) break;
        const { startedAt } = this.state;
        const lastCommand = phase === 'running' && startedAt !== undefined && marker.exitCode !== undefined
          ? { startedAt, endedAt: this.now(), exitCode: marker.exitCode }
          : undefined;
        this.update({
          ...this.state, phase: 'waiting', startedAt: undefined, lastExitCode: marker.exitCode, lastCommand,
        });
        break;
      }
    }
  }

  private update(state: LiveShellState): void {
    this.state = state;
    this.publish(state);
  }
}
