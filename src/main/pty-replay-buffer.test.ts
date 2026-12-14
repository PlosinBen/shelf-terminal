import { describe, expect, it } from 'vitest';
import { PTY_REPLAY_MAX_BYTES, PtyReplayBuffer } from './pty-replay-buffer';

describe('PtyReplayBuffer', () => {
  it('rebases retained end offsets after truncating the start and drops live timing', () => {
    const replay = new PtyReplayBuffer();
    const prefix = 'x'.repeat(PTY_REPLAY_MAX_BYTES - 1) + '\n';
    replay.append(prefix, [{ kind: 'C', id: 1, offset: 1 }]);
    replay.append('😀done', [{ kind: 'D', id: 1, offset: 6, exitCode: 1, durationMs: 5500 }]);
    expect(replay.snapshot()).toBe('😀done');
    expect(replay.snapshotBoundaries()).toEqual([{ kind: 'D', id: 1, offset: 6, exitCode: 1 }]);
  });

  it('keeps exactly 128 KiB when the oldest line can be dropped cleanly', () => {
    const replay = new PtyReplayBuffer();
    const retained = 'x'.repeat(PTY_REPLAY_MAX_BYTES - 1) + '\n';
    replay.append('old line\r\n');
    replay.append(retained);
    expect(Buffer.byteLength(replay.snapshot())).toBe(PTY_REPLAY_MAX_BYTES);
    expect(replay.snapshot()).toBe(retained);
  });

  it('trims by UTF-8 bytes and starts at a complete line', () => {
    const replay = new PtyReplayBuffer();
    replay.append('😀'.repeat(PTY_REPLAY_MAX_BYTES / 4));
    expect(Buffer.byteLength(replay.snapshot())).toBe(PTY_REPLAY_MAX_BYTES);
    replay.append('\r\n新しい行\r\n');
    expect(replay.snapshot()).toBe('新しい行\r\n');
  });

  it('does not start replay at a newline inside a split control string', () => {
    const replay = new PtyReplayBuffer();
    replay.append('\x1b]0;' + 'x'.repeat(PTY_REPLAY_MAX_BYTES));
    expect(replay.snapshot()).toBe('');
    replay.append('\nfake boundary\x1b');
    replay.append('\\rest of line\r\n\x1b[31mred\x1b[0m\r\n');
    expect(replay.snapshot()).toBe('\x1b[31mred\x1b[0m\r\n');
  });

  it('finds a safe boundary when rescanning retained data', () => {
    const replay = new PtyReplayBuffer();
    replay.append('\x1bPpayload\n' + 'x'.repeat(PTY_REPLAY_MAX_BYTES - 20));
    replay.append('\x1b\\\n' + 'y'.repeat(40));
    expect(replay.snapshot()).toBe('y'.repeat(40));
  });
});
