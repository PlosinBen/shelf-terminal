import type { IBufferLine } from '@xterm/xterm';

export interface TerminalFilename {
  text: string;
  start: number;
  end: number;
}

const name = String.raw`[\p{L}\p{M}\p{N}_.@%+-]+`;
const explicitPath = String.raw`(?:${name}[/\\])+${name}`;
const bareFilename = String.raw`[\p{L}\p{N}_@%+-]${name}?\.[\p{L}\p{M}\p{N}_-]+`;
const filenamePattern = new RegExp(String.raw`(^|[\s("'=])((?:${explicitPath}|${bareFilename})(?::[1-9]\d*(?::[1-9]\d*)?)?)(?=$|[\s"'(),;\[\]])`, 'gu');

/** Screen cell columns, including wide characters and combining text. */
export function terminalFilenames(line: IBufferLine): TerminalFilename[] {
  let text = '';
  const columns: number[] = [];
  for (let column = 0; column < line.length; column++) {
    const cell = line.getCell(column);
    if (!cell?.getWidth()) continue;
    const chars = cell.getChars() || ' ';
    for (let i = 0; i < chars.length; i++) columns.push(column);
    text += chars;
  }
  return [...text.matchAll(filenamePattern)].map(match => {
    const index = match.index + match[1].length;
    const last = columns[index + match[2].length - 1];
    return { text: match[2], start: columns[index], end: last + (line.getCell(last)?.getWidth() ?? 1) };
  });
}
