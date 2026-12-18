import type { Project } from '@shared/projects';
import { sameProjectTarget } from '@shared/project-target';
import { powershellCommand } from '../connector/worktree-probe';
import { shellSingleQuote as quote } from '../connector/file-utils';
import { getProjectsRepository } from '../projects/repository-provider';
import { inspectWorktreeTarget } from './reconcile';

export const LEGACY_CHECKOUT_FILES_ERROR =
  'This checkout contains files from the retired Feature Note Directory. Preserve the original files and attachments before deleting the checkout.';

export function registeredCheckout(projectId: string) {
  const repo = getProjectsRepository();
  const project = repo.get(projectId);
  const parent = project?.parentProjectId && repo.get(project.parentProjectId);
  if (!project || !parent || parent.parentProjectId || !sameProjectTarget(parent, { connection: project.connection, cwd: parent.cwd })) {
    throw new Error('Cannot verify the registered worktree and its parent');
  }
  return { project, parent };
}

const INVENTORY_COMPLETE = 'shelf-legacy-inventory-complete';
const INVENTORY_TRAILER = INVENTORY_COMPLETE + '\0';

function records(output: string, prefix = ''): string[] {
  if (!output) return [];
  if (!output.endsWith('\0')) throw new Error('Incomplete file inventory');
  const paths = output.slice(0, -1).split('\0');
  if (paths.some(path => !path.startsWith(prefix) || path.length === prefix.length || path.includes('\uFFFD'))) {
    throw new Error('Unexpected file inventory');
  }
  return paths;
}

export async function inspectRegisteredCheckout(projectId: string) {
  const registered = registeredCheckout(projectId);
  const { project } = registered;
  const target = await inspectWorktreeTarget(projectId);
  const identity = target.source.identity;
  const previous = project.worktreeState?.identity;
  if ((previous && (previous.gitDir !== identity.gitDir || previous.commonDir !== identity.commonDir))
    || (await target.probe.git(project.cwd, 'rev-parse', '--show-prefix')).trim()) {
    throw new Error('Worktree checkout identity changed. Rescan before deleting it.');
  }
  return { ...registered, ...target };
}

function windowsInventory(parts: string[]): string {
  const literal = (value: string) => "'" + value.replace(/'/g, "''") + "'";
  if (parts.some(part => /[:*?"<>|]|[. ]$/.test(part))) throw new Error('Invalid saved directory on Windows');
  return powershellCommand(`
    function Write-InventoryComplete { [Console]::Write('${INVENTORY_COMPLETE}' + [char]0) }
    $relative = '.'
    foreach ($part in @(${parts.map(literal).join(',')})) {
      $relative = Join-Path $relative $part
      try { $attributes = [IO.File]::GetAttributes($relative) }
      catch [IO.FileNotFoundException] { Write-InventoryComplete; exit 0 }
      catch [IO.DirectoryNotFoundException] { Write-InventoryComplete; exit 0 }
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
          !($attributes -band [IO.FileAttributes]::Directory)) { exit 1 }
    }
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($relative)
    while ($pending.Count) {
      foreach ($entry in (Get-ChildItem -LiteralPath ($pending.Pop()) -Force)) {
        $path = $entry.FullName
        if ($entry.PSIsContainer -and !($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
          $pending.Push($path)
        } else {
          $prefix = (Get-Location).ProviderPath.TrimEnd([char]92) + [char]92
          if (!$path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { exit 1 }
          [Console]::Write('./' + $path.Substring($prefix.Length).Replace([char]92, [char]47) + [char]0)
        }
      }
    }
    Write-InventoryComplete
  `);
}

/** Inventory entries only. Git's index distinguishes local files from ordinary tracked content. */
export async function legacyCheckoutFiles(project: Project): Promise<string[]> {
  if (!project.parentProjectId || !project.featureNoteDir) return [];
  try {
    const raw = project.featureNoteDir.trim().replace(/\/+$/, '');
    const parts = raw.split('/');
    if (/[\\\x00-\x1f]/.test(raw) || parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
      throw new Error('Invalid saved directory');
    }
    const { project: current } = registeredCheckout(project.id);
    if (current !== project && (current.featureNoteDir !== project.featureNoteDir || current.parentProjectId !== project.parentProjectId
      || !sameProjectTarget(current, project))) throw new Error('Worktree settings changed');
    const { source, probe, runtime, windows } = await inspectRegisteredCheckout(project.id);
    // Check every scope segment before traversal. find's default physical walk
    // reports nested symlink entries but never observes their targets.
    const scopes = parts.map(part => quote('./' + part));
    const script = `inventory_complete() { printf '%s\\000' ${quote(INVENTORY_COMPLETE)}; }
    root=$(pwd -P) || exit 1
    for scope in ${scopes.join(' ')}; do
      if [ -L "$scope" ]; then exit 1; fi
      if [ ! -e "$scope" ]; then inventory_complete; exit $?; fi
      if [ ! -d "$scope" ] || [ ! -r "$scope" ] || [ ! -x "$scope" ]; then exit 1; fi
      cd -P "$scope" || exit 1
    done
    expected="$root"/${quote(raw)}
    [ "$(pwd -P)" = "$expected" ] || exit 1
    find -P . ! -type d -print0 || exit 1
    [ "$(pwd -P)" = "$expected" ] || exit 1
    inventory_complete`;
    const observed = await runtime.exec(source.identity.checkoutPath, windows ? windowsInventory(parts) : `sh -c ${quote(script)}`);
    if (observed.stderr.trim() || !observed.stdout.endsWith(INVENTORY_TRAILER)) {
      throw new Error('Could not verify completion of the saved directory inventory');
    }
    const prefix = windows ? './' + raw + '/' : './';
    const localPaths = records(observed.stdout.slice(0, -INVENTORY_TRAILER.length), prefix).map(path => windows ? path.slice(2) : raw + '/' + path.slice(2));
    if (!localPaths.length) return [];
    const tracked = await probe.git(source.identity.checkoutPath, '--literal-pathspecs', 'ls-files', '--cached', '-z', '--', raw);
    const known = new Set(records(windows ? tracked.replace(/(\0)\r?\n$/, '$1') : tracked, raw + '/'));
    return localPaths.filter(path => !known.has(path)).sort();
  } catch {
    throw new Error('Unable to verify the retired Feature Note Directory. Preserve the original files and attachments before deleting the checkout.');
  }
}

export async function requireLegacyCheckoutFilesHandled(project: Project, discardedPaths?: readonly string[]) {
  const paths = await legacyCheckoutFiles(project);
  if (paths.length && (!discardedPaths || paths.length !== discardedPaths.length
    || paths.some((path, index) => path !== discardedPaths[index]))) {
    throw new Error(LEGACY_CHECKOUT_FILES_ERROR);
  }
}
