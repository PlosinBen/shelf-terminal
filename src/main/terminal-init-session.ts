import type { Shell } from './connector';
import { ShelfOscRouter, type ShelfOscFrame } from '@shared/shelf-osc';
import {
  TERMINAL_INIT_OSC_ROUTE,
  TERMINAL_INIT_PHASE,
  TERMINAL_INIT_RESULT,
  decodeTerminalInitFrame,
  type TerminalInitPhase,
} from '@shared/terminal-init-osc';
import {
  EXTERNAL_URL_OSC_ROUTE,
  decodeExternalUrlOscFrame,
} from '@shared/external-url-osc';

export const TERMINAL_STARTUP_LOG_TAG = 'terminal-startup';

const RUNNER_FALLBACK_MS = 10_000;

export const TERMINAL_SESSION_PHASE = {
  runnerInitializing: 'runner-initializing',
  initScript: 'init-script',
  tabCommand: 'tab-command',
  ready: 'ready',
  failed: 'failed',
  disposed: 'disposed',
} as const;

export type TerminalSessionPhase = typeof TERMINAL_SESSION_PHASE[keyof typeof TERMINAL_SESSION_PHASE];
export type TerminalInitMode = 'explicit' | 'native';

export interface TerminalInitSessionOptions {
  readonly shell: Shell;
  readonly nonce: string;
  readonly mode: TerminalInitMode;
  readonly directiveMode?: 'shell' | 'none';
  readonly commandTerminator?: '\n' | '\r';
  readonly initScript?: string;
  readonly tabCmd?: string;
  readonly onVisibleData: (data: string, interactive: boolean) => void;
  readonly onPhase: (phase: TerminalSessionPhase) => void;
  /** Metadata only: never include shell content, commands or nonce. */
  readonly onDiagnostic?: (message: string) => void;
  readonly onStartupFailure: (reason: string) => void;
  readonly onProtocolAnomaly?: (reason: string) => void;
  readonly onIsolationUnconfirmed?: () => void;
  readonly onExternalUrl?: (url: string) => void;
}

/** Main-owned input/output gate and automatic-command state machine. */
export class TerminalInitSession {
  private readonly router = new ShelfOscRouter();
  private phase: TerminalSessionPhase = TERMINAL_SESSION_PHASE.runnerInitializing;
  private fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  private started = false;

  constructor(private readonly options: TerminalInitSessionOptions) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.options.onPhase(this.phase);
    if (this.options.mode === 'native') {
      this.submitNativeAutomaticCommands();
      return;
    }
    this.fallbackTimer = setTimeout(() => {
      if (this.options.directiveMode === 'none') this.failStartup('shell did not report readiness');
      else this.enterFallback();
    }, RUNNER_FALLBACK_MS);
  }

  handleData(data: string): void {
    if (this.phase === TERMINAL_SESSION_PHASE.disposed || this.phase === TERMINAL_SESSION_PHASE.failed) return;
    let visibleBuffer = '';
    let visiblePhase: TerminalSessionPhase | undefined;
    const flushVisible = () => {
      if (visibleBuffer) this.options.onVisibleData(visibleBuffer, visiblePhase === TERMINAL_SESSION_PHASE.ready);
      visibleBuffer = '';
      visiblePhase = undefined;
    };
    const routeVisible = (visible: string) => {
      if (this.phase === TERMINAL_SESSION_PHASE.runnerInitializing) {
        flushVisible();
        return;
      }
      if (visiblePhase && visiblePhase !== this.phase) flushVisible();
      visiblePhase = this.phase;
      visibleBuffer += visible;
    };
    const result = this.router.push(
      data,
      {
        [TERMINAL_INIT_OSC_ROUTE]: (frame) => this.handleTerminalInitFrame(frame),
        [EXTERNAL_URL_OSC_ROUTE]: (frame) => this.handleExternalUrlFrame(frame),
      },
      routeVisible,
    );
    flushVisible();
    for (const anomaly of result.anomalies) {
      this.options.onProtocolAnomaly?.(`${anomaly.kind}:${anomaly.route ?? 'unknown'}`);
    }
  }

  currentPhase(): TerminalSessionPhase {
    return this.phase;
  }

  writeUser(data: string): void {
    switch (this.phase) {
      case TERMINAL_SESSION_PHASE.initScript: {
        const interrupts = [...data].filter((character) => character === '\x03').join('');
        if (interrupts) this.options.shell.write(interrupts);
        return;
      }
      case TERMINAL_SESSION_PHASE.ready:
        this.options.shell.write(data);
        return;
      default:
        return;
    }
  }

  failStartup(reason: string): void {
    if (this.phase === TERMINAL_SESSION_PHASE.failed
      || this.phase === TERMINAL_SESSION_PHASE.disposed) return;
    this.clearFallback();
    this.setPhase(TERMINAL_SESSION_PHASE.failed);
    this.options.onStartupFailure(reason);
  }

  dispose(): void {
    if (this.phase === TERMINAL_SESSION_PHASE.disposed) return;
    this.clearFallback();
    this.setPhase(TERMINAL_SESSION_PHASE.disposed);
  }

  private handleTerminalInitFrame(frame: ShelfOscFrame): boolean {
    if (this.phase === TERMINAL_SESSION_PHASE.ready
      || this.phase === TERMINAL_SESSION_PHASE.failed
      || this.phase === TERMINAL_SESSION_PHASE.disposed) return false;

    const expectedPhase = this.expectedProtocolPhase();
    if (!expectedPhase) return false;
    const decoded = decodeTerminalInitFrame(frame, this.options.nonce, expectedPhase);
    if (!decoded.ok) {
      if (decoded.reason === 'unsupported-version') return false;
      this.options.onProtocolAnomaly?.(decoded.reason);
      return true;
    }

    if (decoded.payload.phase === TERMINAL_INIT_PHASE.runner) {
      this.onRunnerResult(decoded.payload.result);
    } else {
      this.onInitScriptResult(decoded.payload.result);
    }
    return true;
  }

  private handleExternalUrlFrame(frame: ShelfOscFrame): boolean {
    const decoded = decodeExternalUrlOscFrame(frame);
    if (!decoded.ok && decoded.reason === 'unsupported-version') return false;
    if (!decoded.ok) {
      this.options.onProtocolAnomaly?.('external-url:invalid-payload');
      return true;
    }
    if (this.phase !== TERMINAL_SESSION_PHASE.runnerInitializing) {
      this.options.onExternalUrl?.(decoded.url);
    }
    return true;
  }

  private expectedProtocolPhase(): TerminalInitPhase | undefined {
    if (this.phase === TERMINAL_SESSION_PHASE.runnerInitializing) return TERMINAL_INIT_PHASE.runner;
    if (this.phase === TERMINAL_SESSION_PHASE.initScript) return TERMINAL_INIT_PHASE.initScript;
    return undefined;
  }

  private onRunnerResult(result: string): void {
    this.options.onDiagnostic?.(`runner-result=${result}`);
    this.clearFallback();
    if (result === TERMINAL_INIT_RESULT.isolationUnconfirmed) {
      this.options.onIsolationUnconfirmed?.();
    }

    const normalDirective = this.options.directiveMode === 'none' ? '' : this.directive('normal');
    if (this.options.initScript) {
      this.setPhase(TERMINAL_SESSION_PHASE.initScript);
      if (normalDirective) this.writeAutomatic(normalDirective, 'runner-directive');
      return;
    }

    const command = `${normalDirective}${this.line(this.options.tabCmd)}`;
    if (command) this.writeAutomatic(command, 'runner-directive');
    this.setPhase(TERMINAL_SESSION_PHASE.ready);
  }

  private onInitScriptResult(result: string): void {
    this.options.onDiagnostic?.(`init-script-result=${result}`);
    if (result === TERMINAL_INIT_RESULT.success && this.options.tabCmd) {
      this.setPhase(TERMINAL_SESSION_PHASE.tabCommand);
      this.writeAutomatic(this.line(this.options.tabCmd), 'tab-command');
    }
    if (result === TERMINAL_INIT_RESULT.failure) this.options.onStartupFailure('project init script failed');
    if (result === TERMINAL_INIT_RESULT.cancelled) this.options.onStartupFailure('project init script was cancelled');
    this.setPhase(TERMINAL_SESSION_PHASE.ready);
  }

  private submitNativeAutomaticCommands(): void {
    const commands = `${this.line(this.options.initScript)}${this.line(this.options.tabCmd)}`;
    if (commands) this.writeAutomatic(commands, 'native-commands');
    this.setPhase(TERMINAL_SESSION_PHASE.ready);
  }

  private enterFallback(): void {
    if (this.phase !== TERMINAL_SESSION_PHASE.runnerInitializing) return;
    this.options.onDiagnostic?.(`fallback timeoutMs=${RUNNER_FALLBACK_MS}`);
    this.fallbackTimer = undefined;
    const commands = `${this.directive('fallback')}${this.line(this.options.initScript)}${this.line(this.options.tabCmd)}`;
    this.writeAutomatic(commands, 'fallback-commands');
    this.setPhase(TERMINAL_SESSION_PHASE.ready);
  }

  private writeAutomatic(data: string, kind: string): void {
    this.options.onDiagnostic?.(`write-start kind=${kind} bytes=${Buffer.byteLength(data, 'utf8')}`);
    this.options.shell.write(data);
    // This confirms the write call returned, not that the target consumed it.
    this.options.onDiagnostic?.(`write-complete kind=${kind}`);
  }

  private line(command: string | undefined): string {
    return command ? `${command}${this.options.commandTerminator ?? '\n'}` : '';
  }

  private directive(result: 'normal' | 'fallback'): string {
    return `: __SHELF_INIT_DIRECTIVE__ ${this.options.nonce} ${result}\n`;
  }

  private setPhase(phase: TerminalSessionPhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.options.onPhase(phase);
  }

  private clearFallback(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = undefined;
  }

}
