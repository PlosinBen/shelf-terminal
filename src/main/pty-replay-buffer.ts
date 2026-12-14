import { SHELL_COMMAND, type TerminalBoundary } from '@shared/terminal-shell-integration';

export const PTY_REPLAY_MAX_BYTES = 128 * 1024;

type EscapeState = 'ground' | 'escape' | 'intermediate' | 'csi' | 'osc' | 'string' | 'osc-escape' | 'string-escape';

/** Retains a suffix starting at the original stream start or after a ground-state LF. */
export class PtyReplayBuffer {
  private data = '';
  private escapeState: EscapeState = 'ground';
  private discardingLine = false;
  private totalLength = 0;
  private boundaries: TerminalBoundary[] = [];

  append(chunk: string, boundaries: readonly TerminalBoundary[] = []): void {
    for (const boundary of boundaries) {
      const offset = this.totalLength + boundary.offset;
      this.boundaries.push(boundary.kind === SHELL_COMMAND.end ? { ...boundary, offset, durationMs: undefined } : { ...boundary, offset });
    }
    this.totalLength += chunk.length;
    // Use bytes for the budget and string indexes for slicing. LF is ASCII,
    // so slicing after it never splits a surrogate pair or UTF-8 sequence.
    const combined = this.data + chunk;
    const bytes = Buffer.byteLength(combined);
    const minimumDrop = Math.max(0, bytes - PTY_REPLAY_MAX_BYTES);
    let safeStart = this.discardingLine ? -1 : 0;

    // Previously retained data has already advanced the live parser. Replay
    // its boundaries from ground only when we need to trim it.
    if (minimumDrop > 0 && !this.discardingLine) {
      safeStart = -1;
      this.escapeState = 'ground';
    }
    const scanFrom = minimumDrop > 0 && !this.discardingLine ? 0 : this.data.length;
    let measuredThrough = 0;
    let droppedBytes = 0;
    for (let index = scanFrom; index < combined.length; index++) {
      const char = combined[index];
      this.advance(char);
      if (char === '\n' && this.escapeState === 'ground' && safeStart < 0) {
        droppedBytes += Buffer.byteLength(combined.slice(measuredThrough, index + 1));
        measuredThrough = index + 1;
        if (droppedBytes >= minimumDrop) safeStart = measuredThrough;
      }
    }

    this.discardingLine = safeStart < 0;
    this.data = this.discardingLine ? '' : combined.slice(safeStart);
    const start = this.totalLength - this.data.length;
    if (this.boundaries[0]?.offset <= start) this.boundaries = this.boundaries.filter(boundary => boundary.offset > start);
  }

  snapshot(): string {
    return this.data;
  }

  snapshotBoundaries(): TerminalBoundary[] {
    const start = this.totalLength - this.data.length;
    return this.boundaries.map(boundary => ({ ...boundary, offset: boundary.offset - start }));
  }

  private advance(char: string): void {
    const state = this.escapeState;
    if (char === '\x18' || char === '\x1a' || char === '\x9c') {
      this.escapeState = 'ground';
      return;
    }
    if (state === 'osc' || state === 'osc-escape' || state === 'string' || state === 'string-escape') {
      const osc = state === 'osc' || state === 'osc-escape';
      const afterEscape = state === 'osc-escape' || state === 'string-escape';
      if ((osc && char === '\x07') || (afterEscape && char === '\\')) {
        this.escapeState = 'ground';
      } else {
        this.escapeState = char === '\x1b' ? (osc ? 'osc-escape' : 'string-escape') : (osc ? 'osc' : 'string');
      }
      return;
    }
    if (char === '\x1b') {
      this.escapeState = 'escape';
    } else if (char === '\x9b' || (state === 'escape' && char === '[')) {
      this.escapeState = 'csi';
    } else if (char === '\x9d' || (state === 'escape' && char === ']')) {
      this.escapeState = 'osc';
    } else if ('\x90\x98\x9e\x9f'.includes(char) || (state === 'escape' && 'PX^_'.includes(char))) {
      this.escapeState = 'string';
    } else if ((state === 'escape' || state === 'intermediate') && char >= ' ' && char <= '/') {
      this.escapeState = 'intermediate';
    } else if ((state === 'csi' && char >= '@' && char <= '~')
      || ((state === 'escape' || state === 'intermediate') && char >= '0' && char <= '~')) {
      this.escapeState = 'ground';
    }
  }
}
