import { SHELL_OSC, SHELL_OSC_MAX_BODY } from './terminal-shell-integration';

export interface ShellOscHandlers {
  osc(code: string, body: string, offset: number): void;
  alternateScreen(active: boolean): void;
}

/** Observes terminal controls without removing bytes from the display stream. */
export class ShellOscStream {
  private state: 'text' | 'escape' | 'osc' | 'csi' | 'string' = 'text';
  private body = '';
  private overflow = false;
  private escaped = false;

  push(data: string, handlers: ShellOscHandlers): void {
    if (this.state === 'text' && !/[\x1b\x90\x98\x9b-\x9f]/u.test(data)) return;
    for (let index = 0; index < data.length; index++) {
      const char = data[index];
      if (char === '\x18' || char === '\x1a') {
        this.state = 'text';
        continue;
      }
      if (this.state === 'osc' || this.state === 'string') {
        const osc = this.state === 'osc';
        if ((osc && char === '\x07') || char === '\x9c' || (this.escaped && char === '\\')) {
          if (osc && !this.overflow) {
            const sep = this.body.indexOf(';');
            const code = this.body.slice(0, sep);
            if (code === SHELL_OSC.cwd || code === SHELL_OSC.command) handlers.osc(code, this.body.slice(sep + 1), index + 1);
          }
          this.state = 'text';
        } else if (this.escaped) {
          // A doubled ESC in a tmux DCS is data. Reject stray ESC inside OSC.
          if (osc) this.overflow = true;
          this.escaped = false;
        } else if (char === '\x1b') {
          this.escaped = true;
        } else if (osc) {
          this.append(char, SHELL_OSC_MAX_BODY + 4);
        }
        continue;
      }
      if (char === '\x1b') {
        this.state = 'escape';
        continue;
      }
      if (char === '\x9d' || (this.state === 'escape' && char === ']')) {
        this.begin('osc');
      } else if (char === '\x9b' || (this.state === 'escape' && char === '[')) {
        this.begin('csi');
      } else if ('\x90\x98\x9e\x9f'.includes(char) || (this.state === 'escape' && 'PX^_'.includes(char))) {
        this.begin('string');
      } else if (this.state === 'csi') {
        if (char >= '@' && char <= '~') {
          if (!this.overflow && (char === 'h' || char === 'l') && this.body.startsWith('?')
            && this.body.slice(1).split(';').some(mode => ['47', '1047', '1049'].includes(mode))) {
            handlers.alternateScreen(char === 'h');
          }
          this.state = 'text';
        } else {
          this.append(char, 64);
        }
      } else {
        this.state = 'text';
      }
    }
  }

  private begin(state: 'osc' | 'csi' | 'string'): void {
    this.state = state;
    this.body = '';
    this.overflow = false;
    this.escaped = false;
  }

  private append(char: string, limit: number): void {
    if (this.body.length < limit) this.body += char;
    else this.overflow = true;
  }
}
