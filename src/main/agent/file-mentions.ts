import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Connector } from '../connector';

const excludedDirectories = ['.git', '.tmp', 'node_modules'];
const maxLocalEntries = 100_000;
const remoteFind = 'find . \\( ' + excludedDirectories.map(name => `-name ${name}`).join(' -o ')
  + ' \\) -prune -o -type f -print0';

async function listLocalFiles(cwd: string): Promise<string[]> {
  const pending = [''];
  const files: string[] = [];
  let entriesVisited = 0;
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = await readdir(path.join(cwd, directory), { withFileTypes: true });
    entriesVisited += entries.length;
    if (entriesVisited > maxLocalEntries) throw new Error('The workspace is too large to search for files');
    for (const entry of entries) {
      if (excludedDirectories.includes(entry.name)) continue;
      const relative = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) pending.push(relative);
      if (entry.isFile()) files.push(relative);
    }
  }
  return files;
}

export async function listMentionFiles(cwd: string, remote?: Pick<Connector, 'exec'>): Promise<string[]> {
  if (!remote) return listLocalFiles(cwd);
  const { stdout } = await remote.exec(cwd, remoteFind);
  return stdout.split('\0').filter(file => file.startsWith('./')).map(file => file.slice(2));
}

export function matchMentionFiles(files: readonly string[], query: string): string[] {
  const parts = query.toLowerCase().split('/');
  const name = parts.pop()!;
  const directory = parts.join('/');
  const matches: { file: string; rank: number }[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const basename = lower.slice(lower.lastIndexOf('/') + 1);
    if (directory && !lower.startsWith(directory + '/')) continue;
    if (!basename.includes(name)) continue;
    const rank = basename === name ? 0 : basename.startsWith(name) ? 1 : 2;
    matches.push({ file, rank });
  }
  return matches.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file)).slice(0, 20).map(match => match.file);
}
