import { createDoubleShift } from '@shared/double-shift';
import { keyCombo } from '@shared/key-combo';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { isAgentProvider, type AgentProvider } from '@shared/agent-providers';
import { IPC } from '@shared/ipc-channels';
import { DOUBLE_SHIFT, SEARCH_EVERYWHERE_ACTION, type SearchRuntimeReport, type SearchSnapshot } from '@shared/search-everywhere';
import { TAB_TYPES } from '@shared/types';
import { isWorktreeUnavailable, worktreeLabel } from '@shared/worktree';
import { getMainWindow, getSettings } from './app-state';
import { canAccessProjectFrame, detachedProjectForFrame, getProjectTabOwner, isMainWindowFrame } from './ipc/main-frame';
import { getProjectsRepository } from './projects/repository-provider';
import type { createSearchRecentsStore } from './storage/search-recents-store';

const destinationSchema = z.object({ projectId: z.string(), tabId: z.string().optional() });
const reportSchema = z.object({
  projects: z.array(z.object({
    id: z.string(),
    tabs: z.array(z.object({
      id: z.string(),
      title: z.string(),
      type: z.enum(TAB_TYPES),
      url: z.string().optional(),
      provider: z.custom<AgentProvider>(isAgentProvider).optional(),
      sessionName: z.string().trim().min(1).optional(),
    })),
  })),
  active: destinationSchema.optional(),
});
const reports = new Map<WebContents, SearchRuntimeReport['projects']>();

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  const detached = detachedProjectForFrame(event);
  return isMainWindowFrame(event) || (!!detached && getProjectTabOwner(detached) === event.sender);
}

function available(owner?: WebContents): owner is WebContents {
  return !!owner && !owner.isDestroyed() && !owner.isCrashed();
}

function tabsFor(projectId: string) {
  const owner = getProjectTabOwner(projectId);
  if (!available(owner)) return [];
  return reports.get(owner)?.find(project => project.id === projectId)?.tabs ?? [];
}

function snapshot(recents: SearchSnapshot['recents']): SearchSnapshot {
  const projects = getProjectsRepository().getAll();
  const names = new Map(projects.map(project => [project.id, project.name]));
  return {
    projects: projects.map(project => {
      const { id, name, parentProjectId, connection, cwd } = project;
      const authority = connection.type === 'ssh'
        ? [connection.user && connection.user + '@', connection.host, connection.port && ':' + connection.port].filter(Boolean).join('')
        : connection.type === 'docker' ? connection.container : connection.type === 'wsl' ? connection.distro : '';
      const owner = getProjectTabOwner(id);
      return {
        id, title: parentProjectId ? worktreeLabel(project) : name, name,
        parent: parentProjectId ? names.get(parentProjectId) : undefined,
        location: authority ? `${connection.type}://${authority}/${cwd.replace(/^\/+/, '')}` : cwd,
        connection: { local: 'Local', ssh: 'SSH', docker: 'Docker', wsl: 'WSL' }[connection.type],
        detached: available(owner) && owner !== getMainWindow()?.webContents,
        unavailable: isWorktreeUnavailable(project),
        tabs: tabsFor(id),
      };
    }),
    recents,
  };
}

function changed() {
  for (const owner of reports.keys()) {
    if (available(owner)) owner.send(IPC.SEARCH_EVERYWHERE_CHANGED);
  }
}

export function bindSearchWindow(contents: WebContents) {
  contents.on('did-attach-webview', (_event, guest) => {
    const doubleShift = createDoubleShift();
    guest.on('blur', doubleShift.reset);
    guest.on('before-input-event', (event, input) => {
      const shortcut = getSettings().keybindings[SEARCH_EVERYWHERE_ACTION];
      const key = {
        key: input.key, code: input.code, repeat: input.isAutoRepeat, isComposing: input.isComposing,
        shiftKey: input.shift, altKey: input.alt, metaKey: input.meta, ctrlKey: input.control,
      };
      const down = input.type === 'keyDown';
      const activate = shortcut === DOUBLE_SHIFT
        ? doubleShift.input(key, down, performance.now())
        : !!shortcut && down && !key.repeat && !key.isComposing && keyCombo(key, process.platform === 'darwin') === shortcut;
      if (shortcut !== DOUBLE_SHIFT) doubleShift.reset();
      if (!activate || !available(contents)) return;
      event.preventDefault();
      contents.send(IPC.SEARCH_EVERYWHERE_OPEN);
    });
  });
  const forget = () => {
    for (const jump of jumps.values()) {
      if (jump.owner === contents) jump.finish(false);
    }
    if (reports.delete(contents)) changed();
  };
  contents.once('destroyed', forget);
  contents.on('render-process-gone', forget);
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) forget();
  });
}

const jumps = new Map<number, { owner: WebContents; finish(accepted: boolean): void }>();
let nextJumpId = 0;

export function registerSearchEverywhereHandlers(recents: ReturnType<typeof createSearchRecentsStore>) {
  ipcMain.on(IPC.SEARCH_EVERYWHERE_REPORT, (event, payload: unknown) => {
    if (!trusted(event)) return;
    const parsed = reportSchema.safeParse(payload);
    if (!parsed.success) return;
    const projects = parsed.data.projects.filter(project => canAccessProjectFrame(event, project.id));
    reports.set(event.sender, projects);
    const active = parsed.data.active;
    if (active?.tabId && projects.some(project => project.id === active.projectId
      && project.tabs.some(tab => tab.id === active.tabId))) {
      recents.record(active);
    }
    changed();
  });

  ipcMain.handle(IPC.SEARCH_EVERYWHERE_SNAPSHOT, event => {
    if (!trusted(event)) throw new Error('Search requires a Shelf window');
    return snapshot(recents.get());
  });

  ipcMain.handle(IPC.SEARCH_EVERYWHERE_JUMP, async (event, payload: unknown) => {
    if (!trusted(event)) return false;
    const parsed = destinationSchema.safeParse(payload);
    if (!parsed.success) return false;
    const { projectId, tabId } = parsed.data;
    const project = getProjectsRepository().get(projectId);
    const owner = getProjectTabOwner(projectId);
    if (!project || isWorktreeUnavailable(project) || !available(owner)
      || (tabId !== undefined && !tabsFor(projectId).some(tab => tab.id === tabId))) return false;

    const id = ++nextJumpId;
    const accepted = await new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => jumps.get(id)?.finish(false), 2000);
      jumps.set(id, {
        owner,
        finish(result) {
          clearTimeout(timeout);
          jumps.delete(id);
          resolve(result);
        },
      });
      owner.send(IPC.SEARCH_EVERYWHERE_NAVIGATE, id, parsed.data);
    });
    if (!accepted || getProjectTabOwner(projectId) !== owner || !available(owner)) return false;
    const target = BrowserWindow.fromWebContents(owner);
    if (target && owner !== event.sender && (process.env.NODE_ENV !== 'test' || process.env.SHELF_E2E_NATIVE_FOCUS === '1')) {
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
    }
    return true;
  });

  ipcMain.on(IPC.SEARCH_EVERYWHERE_CONFIRM, (event, id: number, accepted: boolean) => {
    const jump = jumps.get(id);
    if (jump?.owner !== event.sender || event.senderFrame !== event.sender.mainFrame) return;
    jump.finish(accepted === true && trusted(event));
  });
}
