import { BOARD_SCOPE, RECORD_ORIGIN, type UserRecord } from '@shared/agent-message-board';

export function decodeLegacyNote(raw: string, id: string, projectId: string, requireValidImages = false): UserRecord {
  const { meta, body } = parseFrontmatter(raw, requireValidImages);
  return {
    id, origin: RECORD_ORIGIN.USER, scope: BOARD_SCOPE.PROJECT, source: { projectId },
    category: 'note', title: meta.title ?? '', body, isDone: meta.isDone ?? false,
    createdAt: meta.created ?? '', updatedAt: meta.updated ?? '', images: meta.images ?? [],
  };
}

interface ParsedFrontmatter {
  meta: { title?: string; isDone?: boolean; created?: string; updated?: string; images?: string[] };
  body: string;
}

// Tiny frontmatter parser. Only supports the scalar fields we use plus
// `images` as a JSON-encoded array; intentional constraint to avoid
// pulling in a YAML library for this much.
export function parseFrontmatter(raw: string, requireValidImages = false): ParsedFrontmatter {
  const meta: ParsedFrontmatter['meta'] = {};
  const opening = (requireValidImages ? /^\uFEFF?---[ \t]*\r?\n/ : /^---\n/).exec(raw);
  if (!opening) return { meta, body: raw };
  const content = raw.slice(opening[0].length);
  const closing = (requireValidImages ? /^---[ \t]*(?:\r?\n|$)/m : /\n---\n/).exec(content);
  if (!closing) {
    if (requireValidImages) throw new Error('Unterminated legacy note frontmatter');
    return { meta, body: raw };
  }
  const header = content.slice(0, closing.index);
  const body = content.slice(closing.index + closing[0].length);

  for (const line of header.split(requireValidImages ? /\r?\n/ : '\n')) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/i);
    if (!m) {
      if (requireValidImages && line.trim() && !line.trimStart().startsWith('#')) {
        throw new Error('Invalid legacy note frontmatter line');
      }
      continue;
    }
    const key = m[1];
    const valueRaw = m[2].trim();
    if (key === 'title') meta.title = unquote(valueRaw);
    else if (key === 'is_done') meta.isDone = valueRaw === 'true';
    else if (key === 'created') meta.created = unquote(valueRaw);
    else if (key === 'updated') meta.updated = unquote(valueRaw);
    else if (key === 'images') {
      // JSON-encoded array (e.g. ["uuid1.png","uuid2.jpg"]). Filter to safe
      // filenames as defence-in-depth — disk paths are derived from these.
      try {
        const parsed = JSON.parse(valueRaw);
        if (requireValidImages && (meta.images !== undefined || !Array.isArray(parsed)
          || !parsed.every(x => typeof x === 'string' && isSafeFilename(x) && x !== '.'))) {
          throw new Error('Invalid legacy note images');
        }
        if (Array.isArray(parsed)) {
          meta.images = parsed.filter((x): x is string => typeof x === 'string' && isSafeFilename(x));
        }
      } catch (error) {
        if (requireValidImages) throw new Error('Invalid legacy note images', { cause: error });
        meta.images = [];
      }
    } else if (requireValidImages) {
      throw new Error('Unsupported legacy note frontmatter field');
    }
  }
  return { meta, body };
}

function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return s;
}

function quoteForYaml(s: string): string {
  // Quote when the string contains characters that would confuse our naive parser.
  if (/^[A-Za-z0-9._\-:\/+ ]*$/.test(s)) return s;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function encodeLegacyNote(record: UserRecord): string {
  const { title, isDone, createdAt, updatedAt, images, body } = record;
  return [
    '---',
    `title: ${quoteForYaml(title)}`,
    `is_done: ${isDone}`,
    `created: ${createdAt}`,
    `updated: ${updatedAt}`,
    `images: ${JSON.stringify(images)}`,
    '---',
    body,
  ].join('\n');
}

export function isSafeFilename(s: string): boolean {
  if (!s) return false;
  if (s.includes('..') || s.includes('/') || s.includes('\\')) return false;
  return /^[\w.-]+$/.test(s);
}
