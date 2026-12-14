import type { IBuffer, IMarker, Terminal } from '@xterm/xterm';

export interface TerminalCell { row: number; column: number }
export interface TerminalOutputRange { start: TerminalCell; end: TerminalCell }
export interface TerminalEndpoint { marker: IMarker; logicalOffset: number }

export function compareTerminalCells(a: TerminalCell, b: TerminalCell): number {
  return a.row - b.row || a.column - b.column;
}

function wrappedWidth(buffer: IBuffer, row: number, cols: number): number {
  const last = buffer.getLine(row)?.getCell(cols - 1);
  const next = buffer.getLine(row + 1)?.getCell(0);
  // xterm leaves one blank cell before a double-width character that wraps.
  return last?.getChars() === '' && next?.getWidth() === 2 ? cols - 1 : cols;
}

/** Anchor on the logical row so a width reflow can move a boundary to another wrapped row. */
export function captureTerminalEndpoint(term: Terminal): TerminalEndpoint | undefined {
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return undefined;
  const row = buffer.baseY + buffer.cursorY;
  let start = row;
  let logicalOffset = buffer.cursorX;
  while (buffer.getLine(start)?.isWrapped) {
    if (start === 0) return undefined;
    start--;
    logicalOffset += wrappedWidth(buffer, start, term.cols);
  }
  const marker = term.registerMarker(start - row);
  return marker && { marker, logicalOffset };
}

export function resolveTerminalEndpoint(buffer: IBuffer, cols: number, endpoint?: TerminalEndpoint): TerminalCell | undefined {
  if (!endpoint || endpoint.marker.isDisposed || endpoint.marker.line < 0) return undefined;
  let row = endpoint.marker.line;
  if (buffer.getLine(row)?.isWrapped) return undefined;
  let column = endpoint.logicalOffset;
  while (buffer.getLine(row + 1)?.isWrapped) {
    const width = wrappedWidth(buffer, row, cols);
    if (column < width) break;
    row++;
    column -= width;
  }
  if (column > cols || !buffer.getLine(row)) return undefined;
  return { row, column };
}

export function terminalOutputRange(buffer: IBuffer, cols: number, start?: TerminalEndpoint, end?: TerminalEndpoint): TerminalOutputRange | undefined {
  const first = resolveTerminalEndpoint(buffer, cols, start);
  const last = resolveTerminalEndpoint(buffer, cols, end);
  return first && last && compareTerminalCells(first, last) <= 0 ? { start: first, end: last } : undefined;
}

/** Extract displayed cells in [start, end), joining only actual wrapped rows. */
export function readTerminalOutput(buffer: IBuffer, range: TerminalOutputRange): string | undefined {
  if (compareTerminalCells(range.start, range.end) > 0) return undefined;
  let result = '';
  for (let row = range.start.row; row <= range.end.row; row++) {
    const line = buffer.getLine(row);
    if (!line) return undefined;
    if (row > range.start.row && !line.isWrapped) result += '\n';
    const start = row === range.start.row ? range.start.column : 0;
    const wraps = buffer.getLine(row + 1)?.isWrapped === true;
    const end = row === range.end.row ? range.end.column : wraps ? wrappedWidth(buffer, row, line.length) : line.length;
    if (end > start) result += line.translateToString(!wraps && row !== range.end.row, start, end);
  }
  return result;
}

export function commandJumpTarget(lines: readonly { row: number; failed: boolean }[], row: number, direction: 'previous' | 'next' | 'failure'): number | undefined {
  let target: number | undefined;
  for (const line of lines) {
    if (direction === 'next') {
      if (line.row > row && (target === undefined || line.row < target)) target = line.row;
    } else if (line.row < row && (direction !== 'failure' || line.failed) && (target === undefined || line.row > target)) {
      target = line.row;
    }
  }
  return target;
}
