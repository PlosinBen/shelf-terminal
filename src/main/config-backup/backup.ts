import fs from 'fs';
import os from 'os';
import path from 'path';
import { log } from '@shared/logger';
import {
  REPO_MACHINE_MANIFEST,
  REPO_MCP_FILE,
  REPO_SKILLS_DIR,
  type BackupItemSummary,
  type BackupExpectedRevisions,
  type BackupMachineManifest,
  type BackupRunResult,
} from '@shared/config-backup';
import type { McpServerBlock, McpServersFile } from '@shared/mcp';
import { getAppInstanceId } from '../app-instance-id';
import { mcpConfigSourcePath } from '../mcp-projection';
import { skillDirPath } from '../skills-store';
import { withSkillsMutation } from '../skills-mutation';
import { loadBinding, thisMachineBranchRef } from './binding-store';
import { enumerateLiveInventory, enumerateLiveItems } from './enumerate';
import { saveIntent } from './intent-store';
import { createSideCar, type SideCar } from './side-car';
import { validateSkillPayload } from './validation';
import { compareItem, payloadReader, readKeyedMcpFile, STALE_COMPARISON, validatePortableMcp } from './comparison';
import { withConfigBackupOperation } from './operation-lock';

interface BackupSnapshot {
  directory: string;
  selected: BackupItemSummary[];
  mcp: McpServersFile;
}

interface BackupDependencies {
  enumerateLiveItems(): Promise<BackupItemSummary[]>;
  createSideCar(): SideCar;
}

const DEFAULT_DEPENDENCIES: BackupDependencies = {
  enumerateLiveItems,
  createSideCar,
};

function validationFailure(message: string, itemId?: string): BackupRunResult {
  return { ok: false, reason: 'validation', message, ...(itemId ? { itemId } : {}) };
}

function pathEntryExists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function copyValidatedSkill(
  name: string,
  destination: string,
): BackupRunResult | null {
  const itemId = `skill:${name}`;
  const source = skillDirPath(name);
  const validation = validateSkillPayload(name, source);
  if (!validation.valid) {
    return validationFailure(`Cannot back up ${itemId}: ${validation.reason}`, itemId);
  }

  try {
    for (const relative of validation.payloadFiles) {
      const sourceFile = path.join(source, relative);
      const stat = fs.lstatSync(sourceFile);
      if (!stat.isFile()) {
        return validationFailure(`Cannot back up ${itemId}: ${relative} changed while being captured`, itemId);
      }
      const destinationFile = path.join(destination, relative);
      fs.mkdirSync(path.dirname(destinationFile), { recursive: true });
      fs.copyFileSync(sourceFile, destinationFile);
    }
  } catch (error) {
    return validationFailure(
      `Cannot back up ${itemId}: ${error instanceof Error ? error.message : String(error)}`,
      itemId,
    );
  }

  const capturedValidation = validateSkillPayload(name, destination);
  if (!capturedValidation.valid) {
    return validationFailure(`Cannot back up ${itemId}: ${capturedValidation.reason}`, itemId);
  }
  return null;
}

async function captureSelected(
  selectedIds: string[],
  dependencies: BackupDependencies,
): Promise<BackupSnapshot | BackupRunResult> {
  let available: BackupItemSummary[];
  try {
    available = await dependencies.enumerateLiveItems();
  } catch (error) {
    return validationFailure(
      `Could not refresh Backup items: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const byId = new Map(available.map((item) => [item.id, item]));
  const selected: BackupItemSummary[] = [];
  for (const id of selectedIds) {
    const item = byId.get(id);
    if (!item) return validationFailure(`Backup item "${id}" no longer exists`, id);
    if (!item.valid) return validationFailure(`Cannot back up ${id}: ${item.invalidReason}`, id);
    selected.push(item);
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-backup-capture-'));
  const mcp: McpServersFile = {};
  try {
    const liveMcp = selected.some((item) => item.kind === 'mcp')
      ? readKeyedMcpFile(mcpConfigSourcePath(), 'Local mcp-servers.json').servers
      : {};
    for (const item of selected) {
      if (item.kind === 'skill') {
        const failure = copyValidatedSkill(
          item.name,
          path.join(directory, REPO_SKILLS_DIR, item.name),
        );
        if (failure) {
          fs.rmSync(directory, { recursive: true, force: true });
          return failure;
        }
      } else {
        const block = liveMcp[item.name];
        if (!Object.hasOwn(liveMcp, item.name) || validatePortableMcp(item.name, block, false)) {
          fs.rmSync(directory, { recursive: true, force: true });
          return validationFailure(`Backup item "${item.id}" no longer exists`, item.id);
        }
        mcp[item.name] = structuredClone(block) as McpServerBlock;
      }
    }
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    return validationFailure(
      `Could not capture Backup items: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { directory, selected, mcp };
}

function applySelected(
  repoDirectory: string,
  snapshot: BackupSnapshot,
  machineLabel: string,
): string[] {
  const selectedMcp = snapshot.selected.filter((item) => item.kind === 'mcp');
  const remoteMcp = selectedMcp.length > 0
    ? readKeyedMcpFile(path.join(repoDirectory, REPO_MCP_FILE), 'Remote mcp-servers.json').servers
    : null;
  const stagedPaths = [REPO_MACHINE_MANIFEST];

  const skillsRoot = path.join(repoDirectory, REPO_SKILLS_DIR);
  if (snapshot.selected.some((item) => item.kind === 'skill') && pathEntryExists(skillsRoot)) {
    const stat = fs.lstatSync(skillsRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Remote skills path must be a regular directory; nothing was pushed.');
    }
  }
  const manifestFile = path.join(repoDirectory, REPO_MACHINE_MANIFEST);
  if (pathEntryExists(manifestFile)) {
    const stat = fs.lstatSync(manifestFile);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Remote machine.json must be a regular file; nothing was pushed.');
    }
  }

  for (const item of snapshot.selected) {
    if (item.kind !== 'skill') continue;
    const relative = `${REPO_SKILLS_DIR}/${item.name}`;
    const destination = path.join(repoDirectory, relative);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(path.join(snapshot.directory, relative), destination, { recursive: true });
    stagedPaths.push(relative);
  }

  if (remoteMcp) {
    for (const item of selectedMcp) {
      remoteMcp[item.name] = snapshot.mcp[item.name] as McpServerBlock;
    }
    const stable: Record<string, unknown> = Object.create(null);
    for (const name of Object.keys(remoteMcp).sort()) stable[name] = remoteMcp[name];
    fs.writeFileSync(
      path.join(repoDirectory, REPO_MCP_FILE),
      JSON.stringify(stable, null, 2) + '\n',
      'utf-8',
    );
    stagedPaths.push(REPO_MCP_FILE);
  }

  const manifest: BackupMachineManifest = { appInstanceId: getAppInstanceId(), machineLabel };
  fs.writeFileSync(
    manifestFile,
    JSON.stringify(manifest, null, 2) + '\n',
    'utf-8',
  );
  return stagedPaths;
}

/**
 * Capture every selected live item before network work, then replace those
 * whole items on the fetched branch head. Unselected remote content is never
 * interpreted as deletion and remains byte-for-byte untouched.
 */
export async function runBackup(
  selectedIdsInput: string[],
  dependencies: BackupDependencies = DEFAULT_DEPENDENCIES,
  expected?: BackupExpectedRevisions,
): Promise<BackupRunResult> {
  const selectedIds = [...new Set(selectedIdsInput)];
  if (selectedIds.length === 0) {
    return validationFailure('Select at least one Skill or MCP server before Back up.');
  }

  const captured = await withSkillsMutation(() => captureSelected(selectedIds, dependencies));
  if ('ok' in captured) return captured;
  const snapshot = captured;

  const binding = loadBinding();
  if (!binding?.remoteUrl) {
    fs.rmSync(snapshot.directory, { recursive: true, force: true });
    return { ok: false, reason: 'not-bound', message: 'Save a Backup remote URL first.' };
  }

  const branch = thisMachineBranchRef();
  try {
    const changed = await withConfigBackupOperation(async () => {
      const sideCar = dependencies.createSideCar();
      await sideCar.ensureClone(binding.remoteUrl);
      await sideCar.fetch();
      const remoteHead = await sideCar.remoteBranchHead(branch);
      await sideCar.materializeCleanBase(remoteHead);
      const unchanged = new Set<string>();
      if (expected) {
        const saved = loadBinding();
        if (saved?.remoteUrl !== binding.remoteUrl || saved.machineLabel !== binding.machineLabel) {
          throw new Error(STALE_COMPARISON);
        }
        const before = payloadReader(sideCar.dir);
        const after = payloadReader(snapshot.directory, snapshot.mcp);
        const context = backupComparisonContext(binding.remoteUrl, binding.machineLabel);
        for (const item of snapshot.selected) {
          const { comparison } = compareItem(item, before, after, context);
          if (!comparison.revision || comparison.revision !== expected[item.id]) throw new Error(STALE_COMPARISON);
          if (comparison.status === 'unchanged') unchanged.add(item.id);
        }
      }
      const stagedPaths = applySelected(sideCar.dir, {
        ...snapshot,
        selected: snapshot.selected.filter(item => !unchanged.has(item.id)),
      }, binding.machineLabel);
      const committed = await sideCar.stagePathsAndCommit(
        stagedPaths,
        `backup: ${snapshot.selected.length} selected item(s)`,
      );
      if (committed) await sideCar.pushHead(branch, remoteHead);
      return committed;
    });

    saveIntent(selectedIds);
    log.info(
      'config-backup',
      changed
        ? `pushed ${branch} (${snapshot.selected.length} item(s))`
        : `${branch} already up to date — nothing to push`,
    );
    return { ok: true, pushed: changed, branch, itemCount: snapshot.selected.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn('config-backup', `backup to ${branch} failed: ${message}`);
    return { ok: false, reason: 'remote', message };
  } finally {
    fs.rmSync(snapshot.directory, { recursive: true, force: true });
  }
}

export function backupComparisonContext(remoteUrl: string, machineLabel: string): string {
  return JSON.stringify(['backup', remoteUrl, machineLabel, thisMachineBranchRef()]);
}

export async function compareBackup(itemId?: string, expectedRevision?: string) {
  const binding = loadBinding();
  if (!binding?.remoteUrl) throw new Error('Save a Backup remote URL first.');
  return withConfigBackupOperation(async () => {
    const sideCar = createSideCar();
    await sideCar.ensureClone(binding.remoteUrl);
    await sideCar.fetch();
    const head = await sideCar.remoteBranchHead(thisMachineBranchRef());
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-backup-compare-'));
    try {
      const root = path.join(directory, 'remote');
      if (head) await sideCar.exportCommit(head, root);
      return await withSkillsMutation(async () => {
        const current = loadBinding();
        if (current?.remoteUrl !== binding.remoteUrl || current.machineLabel !== binding.machineLabel) {
          throw new Error(STALE_COMPARISON);
        }
        const { items, issues } = await enumerateLiveInventory();
        const before = payloadReader(root);
        const after = payloadReader(null);
        const context = backupComparisonContext(binding.remoteUrl, binding.machineLabel);
        if (itemId !== undefined) {
          const item = items.find(item => item.id === itemId && item.valid);
          if (!item) throw new Error(STALE_COMPARISON);
          const { comparison, diff } = compareItem(item, before, after, context, true);
          if (!diff || comparison.revision !== expectedRevision) throw new Error(STALE_COMPARISON);
          return { diff } as const;
        }
        return {
          items,
          issues,
          comparisons: Object.fromEntries(items.filter(item => item.valid)
            .map(item => [item.id, compareItem(item, before, after, context).comparison])),
        } as const;
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}
