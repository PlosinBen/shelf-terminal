import fs from 'fs';
import path from 'path';
import { parseSkillMeta, skillsCollectionDir } from '../skills-store';
import { mcpConfigSourcePath } from '../mcp-projection';
import { entryStat, readKeyedMcpFile, validatePortableMcp } from './comparison';
import { SKILL_MAIN_FILE } from '@shared/skill-files';
import { backupItemId, type BackupItemSummary, type BackupCategoryIssue } from '@shared/config-backup';
import { validateSkillPayload } from './validation';

/**
 * Enumerate the machine's live, backup-able config items — the per-item
 * checklist the user ticks for Backup. Skills (each folder) + MCP servers (each
 * server). Nothing is read here beyond names/summaries; the actual file copy
 * happens in the Backup action.
 *
 * Ordering is stable (skills then MCP, each alphabetical) so the checklist is
 * deterministic across calls.
 */
export async function enumerateLiveItems(): Promise<BackupItemSummary[]> {
  return (await enumerateLiveInventory()).items;
}

export async function enumerateLiveInventory(): Promise<{ items: BackupItemSummary[]; issues: BackupCategoryIssue[] }> {
  const out: BackupItemSummary[] = [];

  const issues: BackupCategoryIssue[] = [];
  try {
    out.push(...inspectPortableSkills(skillsCollectionDir()));
  } catch {
    issues.push({ scope: 'skill', message: 'Could not read the local Skills directory.' });
  }

  try {
    const { servers } = readKeyedMcpFile(mcpConfigSourcePath(), 'Local mcp-servers.json');
    for (const name of Object.keys(servers).sort()) {
      const block = servers[name];
      const invalidReason = validatePortableMcp(name, block, false);
      const summary = { id: backupItemId('mcp', name), kind: 'mcp' as const, name };
      out.push(invalidReason
        ? { ...summary, valid: false, invalidReason }
        : { ...summary, valid: true, detail: (block as { type: string }).type });
    }
  } catch {
    issues.push({ scope: 'mcp', message: 'Could not read local mcp-servers.json as a keyed JSON object.' });
  }
  return { items: out, issues };
}

export function inspectPortableSkills(directory: string): BackupItemSummary[] {
  const stat = entryStat(directory);
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error('Skills path must be a regular directory.');
  return fs.readdirSync(directory).sort((a, b) => a.localeCompare(b)).map(name => {
    const folder = path.join(directory, name);
    const result = validateSkillPayload(name, folder);
    const item = { id: backupItemId('skill', name), kind: 'skill' as const, name };
    if (!result.valid) return { ...item, valid: false, invalidReason: result.reason };
    const description = parseSkillMeta(fs.readFileSync(path.join(folder, SKILL_MAIN_FILE), 'utf8')).description;
    return { ...item, valid: true, ...(description ? { detail: description } : {}) };
  });
}
