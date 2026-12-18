import fs from 'fs';
import path from 'path';
import { createHash, createHmac, randomBytes } from 'crypto';
import { TextDecoder } from 'util';
import { SKILL_CONTROL_MARKERS, REPO_MCP_FILE, REPO_SKILLS_DIR } from '@shared/config-backup';
import type { BackupDiff, BackupItemComparison, BackupItemSummary } from '@shared/config-backup';
import { isSkillCommandTemporaryPath } from '@shared/skill-commands';
import { validateAuthoredMcpEntry, validateMcpEntry } from '@shared/mcp';
import { mcpConfigSourcePath } from '../mcp-projection';
import { skillsCollectionDir } from '../skills-store';

type Item = Pick<BackupItemSummary, 'kind' | 'name'>;
type MaskedField = { digest: string; visible?: string };
type File = { digest: string; text?: string; executable?: boolean; maskedFields?: Map<string, MaskedField> };
type Snapshot = Map<string, File> | null;
const revisionKey = randomBytes(32);
const maxPreviewBytes = 16 * 1024;
const maxPreviewFiles = 100;
const decoder = new TextDecoder('utf-8', { fatal: true });
export const STALE_COMPARISON = 'Items changed since comparison. Refresh the comparison and review before trying again.';

/** Git preserves only the executable bit of a portable regular file. */
export function isExecutable(stat: fs.Stats): boolean {
  return (stat.mode & 0o100) !== 0;
}

export function entryStat(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function readKeyedMcpFile(file: string, label: string): {
  bytes: Buffer | null;
  servers: Record<string, unknown>;
} {
  const stat = entryStat(file);
  if (!stat) return { bytes: null, servers: Object.create(null) };
  if (!stat.isFile()) throw new Error(`${label} must be a regular file`);
  const bytes = fs.readFileSync(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} is not a keyed JSON object`);
  }
  return { bytes, servers: parsed as Record<string, unknown> };
}

export function validatePortableMcp(name: string, block: unknown, authored: boolean): string | null {
  if (block && typeof block === 'object') {
    const { type } = block as { type?: unknown };
    if (type !== 'stdio' && type !== 'http') return 'Server type must be stdio or http';
  }
  return (authored ? validateAuthoredMcpEntry : validateMcpEntry)(name, block);
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const keys = Object.keys(object).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(object[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'undefined';
}

function maskMcpFields(block: unknown): Map<string, MaskedField> {
  const masked = new Map<string, MaskedField>();
  if (!block || typeof block !== 'object') return masked;
  const fields = block as Record<string, unknown>;
  const known = ['type', 'command', 'args', 'env', 'url', 'headers'];
  for (const key of known) {
    if (!Object.hasOwn(fields, key)) continue;
    const value = fields[key];
    masked.set(key, {
      digest: hash(canonicalJson(value)),
      visible: key === 'type' && (value === 'stdio' || value === 'http') ? value : undefined,
    });
  }
  const extra = Object.fromEntries(Object.entries(fields).filter(([key]) => !known.includes(key)));
  if (Object.keys(extra).length) masked.set('Other fields', { digest: hash(canonicalJson(extra)) });
  return masked;
}

function mcpPreview(
  file: File | undefined,
  opposite: File | undefined,
  side: 'before' | 'after',
): string | undefined {
  if (!file?.maskedFields) return undefined;
  const fields = Object.fromEntries([...file.maskedFields].map(([key, field]) => {
    const other = opposite?.maskedFields?.get(key);
    const label = other && other.digest !== field.digest ? `[redacted — ${side}]` : '[redacted]';
    return [key, field.visible ?? label];
  }));
  return Object.keys(fields).length ? JSON.stringify(fields, null, 2) : '[Unavailable server config]';
}

function skillSnapshot(root: string, preview: boolean): Snapshot {
  if (!entryStat(root)) return null;
  const files = new Map<string, File>();
  let previewCount = 0;
  function walk(directory: string, relative: string): void {
    if (!entryStat(directory)?.isDirectory()) throw new Error('Skill path must be a regular directory.');
    for (const name of fs.readdirSync(directory).sort()) {
      if (!relative && (SKILL_CONTROL_MARKERS.some(marker => marker === name) || isSkillCommandTemporaryPath(name))) continue;
      if (name.toLowerCase() === '.git') throw new Error('Embedded Git metadata is not portable.');
      const entry = path.join(directory, name);
      const key = relative ? relative + '/' + name : name;
      const stat = entryStat(entry);
      if (stat?.isDirectory()) {
        walk(entry, key);
        continue;
      }
      if (!stat?.isFile()) throw new Error('Skill contains an unreadable or unsupported entry.');
      const fd = fs.openSync(entry, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const digest = createHash('sha256');
        const chunk = Buffer.allocUnsafe(64 * 1024);
        const capture = preview && stat.size <= maxPreviewBytes && previewCount++ < maxPreviewFiles;
        const parts: Buffer[] = [];
        let total = 0;
        for (let count = fs.readSync(fd, chunk); count; count = fs.readSync(fd, chunk)) {
          digest.update(chunk.subarray(0, count));
          total += count;
          if (capture && total <= maxPreviewBytes) parts.push(Buffer.from(chunk.subarray(0, count)));
        }
        let text: string | undefined;
        if (capture && total <= maxPreviewBytes) {
          try {
            const decoded = decoder.decode(Buffer.concat(parts));
            if (!decoded.includes('\0')) text = decoded;
          } catch {
            // Binary files retain their change status without a text preview.
          }
        }
        files.set(key, { digest: digest.digest('hex'), text, executable: isExecutable(stat) });
      } finally {
        fs.closeSync(fd);
      }
    }
  }
  walk(root, '');
  return files;
}

export function payloadReader(root: string | null, capturedMcp?: Record<string, unknown>) {
  let servers = capturedMcp;
  return (item: Item, preview = false): Snapshot => {
    if (item.kind === 'mcp') {
      servers ??= readKeyedMcpFile(root === null ? mcpConfigSourcePath() : path.join(root, REPO_MCP_FILE), 'MCP config').servers;
      if (!Object.hasOwn(servers, item.name)) return null;
      const block = servers[item.name];
      return new Map([[REPO_MCP_FILE, {
        digest: hash(canonicalJson(block)),
        maskedFields: preview ? maskMcpFields(block) : undefined,
      }]]);
    }
    const parent = root === null ? skillsCollectionDir() : path.join(root, REPO_SKILLS_DIR);
    const stat = entryStat(parent);
    if (!stat) return null;
    if (!stat.isDirectory()) throw new Error('Skills path must be a regular directory.');
    return skillSnapshot(path.join(parent, item.name), preview);
  };
}

export type PayloadReader = ReturnType<typeof payloadReader>;

function fingerprint(snapshot: Snapshot): string | null {
  if (!snapshot) return null;
  return hash(JSON.stringify([...snapshot].map(([name, file]) => [name, file.digest, file.executable])));
}

export function compareItem(
  item: Item,
  before: PayloadReader,
  after: PayloadReader,
  context: string,
  preview = false,
): { comparison: BackupItemComparison; diff?: BackupDiff } {
  try {
    const oldFiles = before(item, preview);
    const newFiles = after(item, preview);
    const oldRevision = fingerprint(oldFiles);
    const newRevision = fingerprint(newFiles);
    if (newRevision === null) return { comparison: { status: 'unknown', reason: 'Source item is missing.' } };
    const comparison: BackupItemComparison = {
      status: oldRevision === null ? 'new' : oldRevision === newRevision ? 'unchanged' : 'modified',
      revision: createHmac('sha256', revisionKey)
        .update(JSON.stringify([context, item.kind, item.name, oldRevision, newRevision])).digest('hex'),
    };
    if (!preview) return { comparison };
    const files: BackupDiff['files'] = [];
    const names = new Set([...(oldFiles?.keys() ?? []), ...(newFiles?.keys() ?? [])]);
    for (const name of names) {
      const oldFile = oldFiles?.get(name);
      const newFile = newFiles?.get(name);
      if (oldFile?.digest === newFile?.digest && oldFile?.executable === newFile?.executable) continue;
      const oldMode = oldFile?.executable;
      const newMode = newFile?.executable;
      if (files.length === maxPreviewFiles) return { comparison, diff: { files, truncated: true } };
      files.push({
        path: name,
        change: !oldFile ? 'added' : !newFile ? 'removed' : 'modified',
        ...(oldMode !== undefined && newMode !== undefined && oldMode !== newMode
          ? { executable: { before: oldMode, after: newMode } }
          : {}),
        before: item.kind === 'mcp' ? mcpPreview(oldFile, newFile, 'before') : oldFile?.text,
        after: item.kind === 'mcp' ? mcpPreview(newFile, oldFile, 'after') : newFile?.text,
      });
    }
    return { comparison, diff: { files, truncated: false } };
  } catch {
    return { comparison: { status: 'unknown', reason: 'Could not read portable item contents.' } };
  }
}
