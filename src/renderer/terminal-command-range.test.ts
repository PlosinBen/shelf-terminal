import { expect, it } from 'vitest';
import type { IBuffer, IMarker } from '@xterm/xterm';
import { commandJumpTarget, readTerminalOutput, resolveTerminalEndpoint, terminalOutputRange } from './terminal-command-range';
import { terminalFilenames } from './terminal-file-links';

function bufferOf(rows: readonly (string | { wrapped: string })[]): IBuffer {
  return {
    getLine: (row: number) => {
      const item = rows[row];
      if (item === undefined) return undefined;
      const text = typeof item === 'string' ? item : item.wrapped;
      return {
        isWrapped: typeof item !== 'string',
        length: text.length,
        translateToString: (trim: boolean, start: number, end: number) => trim
          ? text.slice(start, end).trimEnd()
          : text.slice(start, end),
        getCell: (i: number) => ({ getWidth: () => 1, getChars: () => text[i] ?? '' }),
      };
    },
  } as IBuffer;
}

const point = (line: number, logicalOffset: number, isDisposed = false) => ({
  marker: { line, isDisposed } as IMarker, logicalOffset,
});

it('reads a half-open range through wrapped and explicit newlines without adding an end newline', () => {
  const buffer = bufferOf(['> echo  ', '01234567', { wrapped: '89 next ' }, 'end$    ']);
  const range = terminalOutputRange(buffer, 8, point(1, 4), point(3, 3))!;
  expect(readTerminalOutput(buffer, range)).toBe('456789 next\nend');
  expect(readTerminalOutput(buffer, { start: { row: 1, column: 7 }, end: { row: 3, column: 0 } })).toBe('789 next\n');
});

it('projects a logical marker after width reflow and rejects lost endpoints', () => {
  const original = bufferOf(['echo x   ', '123456789', { wrapped: 'abc      ' }]);
  const reflowed = bufferOf(['echo ', { wrapped: 'x    ' }, '12345', { wrapped: '6789a' }, { wrapped: 'bc   ' }]);
  const end = point(1, 12);
  expect(resolveTerminalEndpoint(original, 9, end)).toEqual({ row: 2, column: 3 });
  expect(resolveTerminalEndpoint(reflowed, 5, point(2, end.logicalOffset))).toEqual({ row: 4, column: 2 });
  expect(terminalOutputRange(original, 9, point(1, 4, true), end)).toBeUndefined();
  expect(terminalOutputRange(original, 9, point(1, 4), point(1, 30))).toBeUndefined();
  expect(resolveTerminalEndpoint(bufferOf([{ wrapped: 'part' }]), 4, point(0, 2))).toBeUndefined();
});

it('excludes a multiline edit and a following prompt on the same row as the final output', () => {
  const buffer = bufferOf(['% printf', { wrapped: " 'one   " }, "> two'  ", 'one     ', 'two%    ']);
  const range = terminalOutputRange(buffer, 8, point(3, 0), point(4, 3))!;
  expect(readTerminalOutput(buffer, range)).toBe('one\ntwo');
});

it('navigates to the closest earlier failure from the current row', () => {
  const lines = [{ row: 5, failed: true }, { row: 10, failed: false }, { row: 20, failed: true }];
  expect(commandJumpTarget(lines, 19, 'failure')).toBe(5);
  expect(commandJumpTarget(lines, 21, 'failure')).toBe(20);
  expect(commandJumpTarget(lines, 5, 'failure')).toBeUndefined();
  expect(commandJumpTarget(lines, 11, 'previous')).toBe(10);
  expect(commandJumpTarget(lines, 5, 'next')).toBe(10);
});

it('finds relative filenames with line references and avoids URL fragments', () => {
  const line = bufferOf(['file: ./src/main.ts:17 and same.txt https://example.org/x.txt']).getLine(0)!;
  expect(terminalFilenames(line)).toEqual([
    { text: './src/main.ts:17', start: 6, end: 22 },
    { text: 'same.txt', start: 27, end: 35 },
  ]);
  const explicit = bufferOf([String.raw`./Makefile src/README .\docs\LICENSE /root/secret.txt C:\secret.txt`]).getLine(0)!;
  expect(terminalFilenames(explicit).map(({ text }) => text)).toEqual(['./Makefile', 'src/README', String.raw`.\docs\LICENSE`]);
});
