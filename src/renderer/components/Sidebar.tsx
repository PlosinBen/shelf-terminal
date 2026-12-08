import { ResizeSeparator } from './ResizeSeparator';
import { canReorderProject } from '@shared/projects';
import { DEFAULT_MAX_PROJECT_WINDOWS } from '@shared/defaults';
import { isWorktreeUnavailable } from '@shared/worktree';
import { WorktreeScanWarning } from './WorktreeScanWarning';
import React, { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import {
  useStore,
  projectDisplayLabel,
  setActiveProject,
  updateSettings,
  projectHealth,
  HEALTH_RANK,
  toggleHideDisconnected,
  type ReadonlyProjectRuntime,
} from '../store';
import type { ConnectionHealth, ConnectionHealthState } from '@shared/types';
import { emit, Events } from '../events';
import { CONFIRM_REMOVE_EVENT } from './RemoveConfirmDialog';
import { tooltipWithShortcut } from '../utils/format-keybinding';
import { isMac } from '../hooks/useKeybindings';
import { TOGGLE_CONNECTED_FILTER_ACTION } from '@shared/types';
import { computeVisibleProjectIndices } from '../project-grouping';
import { ConnectionPlugIcon, FilterIcon, PinIcon, SearchIcon } from './icons';
import { clampMenuPosition, PROJECT_ACTIONS_MENU_CLASS } from '../menu-position';
import { isContextMenuKey, moveMenuFocus, useKeyboardMenuFocus } from '../utils/renderer-overlay';
import { openShelfModal } from '../shelf-modal';
import { SHELF_MODAL } from '@shared/shelf-modal';

export type ProjectSearchKeyAction = 'up' | 'down' | 'activate' | 'close' | 'none';

export function findProjectSearchMatchIndex(label: string, query: string): number {
  if (query.length === 0) return -1;
  return label.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
}

export function decideProjectSearchKey(key: string, isComposing: boolean): ProjectSearchKeyAction {
  if (isComposing) return 'none';
  switch (key) {
    case 'ArrowDown': return 'down';
    case 'ArrowUp': return 'up';
    case 'Enter': return 'activate';
    case 'Escape': return 'close';
    default: return 'none';
  }
}

export function moveProjectSearchCandidate(
  matchIds: readonly string[],
  currentId: string | null,
  direction: -1 | 1,
): string | null {
  if (matchIds.length === 0) return null;
  const currentIndex = currentId === null ? -1 : matchIds.indexOf(currentId);
  if (currentIndex === -1) return direction === 1 ? matchIds[0] : matchIds[matchIds.length - 1];
  const nextIndex = Math.max(0, Math.min(currentIndex + direction, matchIds.length - 1));
  return matchIds[nextIndex];
}

export function resolveProjectSearchCandidate<T extends { id: string }>(
  matches: readonly T[],
  candidateId: string | null,
): T | undefined {
  // projects#12: Enter can arrive before the candidate effect updates after typing.
  return matches.find((match) => match.id === candidateId) ?? matches[0];
}

// Usable clamp for the draggable sidebar width (px): narrow enough to reclaim
// workspace, wide enough to still read project names.
const SIDEBAR_MIN_WIDTH = 160;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_DEFAULT_WIDTH = 220;
const PROJECT_MENU_MARGIN = 8;
const HEALTH_FLASH_MS = 1800;

function preventButtonFocus(e: React.MouseEvent<HTMLButtonElement>) {
  e.preventDefault();
}

const ProjectAgentActivity = React.memo(function ProjectAgentActivity({
  tabs, lost, descriptionId,
}: {
  tabs: ReadonlyProjectRuntime['tabs'];
  lost: boolean;
  descriptionId: string;
}) {
  const agents = useMemo(() => lost ? [] : tabs.filter(tab => tab.type === 'agent'), [tabs, lost]);
  const running = agents.filter(tab => tab.activity === 'running').length;
  const idle = agents.filter(tab => tab.activity === 'idle').length;
  const total = running + idle;
  const status = running ? (idle ? 'mixed' : 'running') : 'idle';

  return (
    <>
      {total > 0 && <span className="project-agent-rail" data-activity={status} aria-hidden="true" />}
      <span className="project-status-tooltip project-agent-tooltip" id={descriptionId} role="tooltip">
        {agents.map(tab => tab.activity && (
          <span key={tab.id}>{tab.label} · {tab.activity === 'running' ? 'Running' : 'Idle'}</span>
        ))}
      </span>
      {total > 1 && (
        <span className="project-agent-count" aria-hidden="true">
          {status === 'mixed' ? `${idle}/${total}` : total}
        </span>
      )}
    </>
  );
});

function ProjectConnection({ health, descriptionId }: { health: ConnectionHealth; descriptionId: string }) {
  const lost = health.state === 'dead';
  return (
    <span className="project-connection" data-health={health.state}>
      <ConnectionPlugIcon size={14} disconnected={lost} />
      <span className="project-status-tooltip project-connection-tooltip" id={descriptionId} role="tooltip">
        Connection: {lost ? 'lost' : health.state}
        {!lost && health.rttMs != null && ` · ${Math.round(health.rttMs)} ms`}
      </span>
    </span>
  );
}

export function Sidebar() {
  const {
    projects,
    projectWindows,
    activeProjectIndex,
    hideDisconnected,
    settings,
    connectionHealth,
  } = useStore();
  const descriptionPrefix = useId();
  const kb = settings.keybindings;
  const visibleProjectIndices = useMemo(
    () => computeVisibleProjectIndices(projects, hideDisconnected),
    [projects, hideDisconnected],
  );
  const filterLabel = hideDisconnected ? 'Show all projects' : 'Show connected only';
  const connectedListEmpty = hideDisconnected && visibleProjectIndices.length === 0;
  const [projectSearchOpen, setProjectSearchOpen] = useState(false);
  const [projectSearchQuery, setProjectSearchQuery] = useState('');
  const [projectSearchCandidateId, setProjectSearchCandidateId] = useState<string | null>(null);
  const projectSearchInputRef = useRef<HTMLInputElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const projectSearchPriorFocusRef = useRef<HTMLElement | null>(null);
  const projectRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const projectSearchMatches = useMemo(() => {
    if (!projectSearchOpen || projectSearchQuery.length === 0) return [];
    return visibleProjectIndices.flatMap((index) => {
      const project = projects[index];
      if (!project) return [];
      const label = project.parentProjectId ? project.worktreeBranch : project.name;
      if (!label) return [];
      const matchIndex = findProjectSearchMatchIndex(label, projectSearchQuery);
      return matchIndex === -1 ? [] : [{ id: project.id, index, matchIndex }];
    });
  }, [projectSearchOpen, projectSearchQuery, projects, visibleProjectIndices]);
  const searchHasNoMatches = projectSearchQuery.length > 0 && projectSearchMatches.length === 0;
  const projectSearchMatchById = useMemo(
    () => new Map(projectSearchMatches.map((match) => [match.id, match.matchIndex])),
    [projectSearchMatches],
  );
  const [dragId, setDragId] = useState<string | null>(null);
  // Live width while dragging the resize handle; null when not resizing (then the
  // persisted settings width applies). Committed to settings on mouse-up.
  const [resizeWidth, setResizeWidth] = useState<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => resizeCleanupRef.current?.(), []);
  const sidebarWidth = resizeWidth ?? settings.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH;
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ projectId: string; x: number; y: number; trigger?: HTMLElement } | null>(null);
  const menuProjectWindow = contextMenu ? projectWindows.get(contextMenu.projectId) : undefined;
  const menuBesideProjectView = !!menuProjectWindow?.runtime?.tabs.length && !menuProjectWindow.detached;
  const menuRef = useRef<HTMLDivElement>(null);
  useKeyboardMenuFocus(menuRef, contextMenu?.trigger);
  // Clamped on-screen position, measured after the menu mounts. Null until
  // measured → first paint falls back to the raw cursor position.
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);

  const closeProjectSearch = (restorePriorFocus: boolean) => {
    setProjectSearchOpen(false);
    setProjectSearchQuery('');
    setProjectSearchCandidateId(null);
    if (!restorePriorFocus) return;
    const priorFocus = projectSearchPriorFocusRef.current;
    requestAnimationFrame(() => {
      if (priorFocus?.isConnected) priorFocus.focus();
    });
  };

  const toggleProjectSearch = () => {
    if (projectSearchOpen) {
      closeProjectSearch(true);
      return;
    }
    projectSearchPriorFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setProjectSearchOpen(true);
  };

  const clearProjectSearch = () => {
    setProjectSearchQuery('');
    projectSearchInputRef.current?.focus();
  };

  const showAllProjects = (e: React.MouseEvent<HTMLButtonElement>) => {
    toggleHideDisconnected();
    if (projectSearchOpen) {
      projectSearchInputRef.current?.focus();
    } else if (document.activeElement === e.currentTarget) {
      filterButtonRef.current?.focus();
    }
  };

  useEffect(() => {
    if (projectSearchOpen) projectSearchInputRef.current?.focus();
  }, [projectSearchOpen]);

  useEffect(() => {
    setProjectSearchCandidateId(projectSearchMatches[0]?.id ?? null);
  }, [projectSearchMatches]);

  useEffect(() => {
    if (!projectSearchCandidateId) return;
    projectRowRefs.current.get(projectSearchCandidateId)?.scrollIntoView({ block: 'nearest' });
  }, [projectSearchCandidateId]);

  // Row-tint flash on connection-health *worsening* (a one-shot attention pulse;
  // the steady state lives in the plug icon and trailing gradient). Track each project's
  // last-seen aggregate health; when it degrades, flash the row for ~1.8s.
  const prevHealthRef = useRef<Record<string, ConnectionHealthState>>({});
  const [flashingIds, setFlashingIds] = useState<Set<string>>(new Set());
  const healthFlashTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = healthFlashTimers.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);
  useEffect(() => {
    const prev = prevHealthRef.current;
    const next: Record<string, ConnectionHealthState> = {};
    const worsened: string[] = [];
    for (const proj of projects) {
      const h = projectHealth(proj, connectionHealth);
      if (!h) continue;
      next[proj.id] = h.state;
      const before = prev[proj.id];
      if (before && HEALTH_RANK[h.state] > HEALTH_RANK[before] && !healthFlashTimers.current.has(proj.id)) {
        worsened.push(proj.id);
      }
    }
    prevHealthRef.current = next;
    if (worsened.length === 0) return;
    setFlashingIds((s) => new Set([...s, ...worsened]));
    for (const id of worsened) {
      healthFlashTimers.current.set(id, setTimeout(() => {
        healthFlashTimers.current.delete(id);
        setFlashingIds((ids) => {
          const nextIds = new Set(ids);
          nextIds.delete(id);
          return nextIds;
        });
      }, HEALTH_FLASH_MS));
    }
  }, [projects, connectionHealth]);

  // After the menu mounts, measure it and clamp so it never spills off-screen
  // (e.g. right-clicking a project near the bottom edge). Runs before paint, so
  // the corrected position is the one the user sees — no visible jump.
  useLayoutEffect(() => {
    if (!contextMenu || !menuRef.current) {
      setMenuPos(null);
      return;
    }
    const rect = menuRef.current.getBoundingClientRect();
    const availableWidth = menuBesideProjectView ? sidebarWidth : window.innerWidth;
    setMenuPos(
      clampMenuPosition(contextMenu.x, contextMenu.y, rect.width, rect.height, availableWidth, window.innerHeight, PROJECT_MENU_MARGIN),
    );
  }, [contextMenu, menuBesideProjectView, sidebarWidth]);

  useEffect(() => {
    if (!contextMenu) return;
    // A pointer menu owns focus without arming its first action or restoring focus to the row.
    if (!contextMenu.trigger) menuRef.current?.focus({ preventScroll: true });

    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const dismissOnEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      e.preventDefault();
      setContextMenu(null);
    };
    document.addEventListener('mousedown', handler);
    window.addEventListener('keydown', dismissOnEscape);
    const dismissOnBlur = () => setContextMenu(null);
    if (menuBesideProjectView) window.addEventListener('blur', dismissOnBlur);
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('keydown', dismissOnEscape);
      window.removeEventListener('blur', dismissOnBlur);
    };
  }, [contextMenu, menuBesideProjectView]);

  const handleContextMenu = (e: React.MouseEvent, index: number) => {
    e.preventDefault();
    const projectId = projects[index]?.id;
    if (!projectId) return;
    setContextMenu({ projectId, x: e.clientX, y: e.clientY });
  };

  const handleNewProject = () => {
    void openShelfModal(SHELF_MODAL.newProject);
  };

  const handleProjectSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const action = decideProjectSearchKey(e.key, e.nativeEvent.isComposing);
    if (action === 'none') return;
    e.preventDefault();
    if (action === 'close') {
      closeProjectSearch(true);
      return;
    }
    if (action === 'up' || action === 'down') {
      setProjectSearchCandidateId((currentId) => moveProjectSearchCandidate(
        projectSearchMatches.map((match) => match.id),
        currentId,
        action === 'up' ? -1 : 1,
      ));
      return;
    }
    const candidate = resolveProjectSearchCandidate(projectSearchMatches, projectSearchCandidateId);
    if (!candidate) return;
    const restorePriorFocus = candidate.index === activeProjectIndex;
    setActiveProject(candidate.index);
    closeProjectSearch(restorePriorFocus);
  };

  // Drag the right edge to resize. The sidebar is the leftmost pane, so the
  // cursor's clientX is the width. Track live via document listeners (the pointer
  // may leave the thin handle mid-drag) and persist once on release.
  const clampWidth = (width: number) => Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
  const startResize = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizeCleanupRef.current?.();
    setResizeWidth(null);

    const { style } = document.body;
    const previousCursor = style.cursor;
    const previousUserSelect = style.userSelect;
    const onMove = (ev: MouseEvent) => setResizeWidth(clampWidth(ev.clientX));
    const cleanup = () => {
      if (resizeCleanupRef.current !== cleanup) return;
      resizeCleanupRef.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onBlur);
      style.cursor = previousCursor;
      style.userSelect = previousUserSelect;
    };
    const onBlur = () => {
      cleanup();
      setResizeWidth(null);
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      cleanup();
      setResizeWidth(null);
      updateSettings({ sidebarWidth: clampWidth(ev.clientX) });
    };
    resizeCleanupRef.current = cleanup;
    style.cursor = 'col-resize';
    style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onBlur);
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDragId(projects[index].id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', projects[index].id);
  };

  const dragSource = projects.find(project => project.id === dragId);
  const handleDragOver = (e: React.DragEvent, index: number) => {
    if (!dragSource || !canReorderProject(dragSource, projects[index])) {
      e.dataTransfer.dropEffect = 'none';
      setDragOverIndex(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };

  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    const target = projects[toIndex];
    if (dragSource && canReorderProject(dragSource, target)) {
      emit(Events.REORDER_PROJECTS, dragSource.id, target.id);
    }
    setDragId(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragId(null);
    setDragOverIndex(null);
  };

  return (
    <aside className="sidebar" style={{ width: sidebarWidth }}>
      <div className="sidebar-header">
        <span>Shelf</span>
        <span className="sidebar-header-actions">
          <button className="sidebar-btn" tabIndex={-1} onMouseDown={preventButtonFocus} onClick={() => void openShelfModal(SHELF_MODAL.settings)} aria-label="Settings" title={tooltipWithShortcut('Settings', kb.openSettings, isMac)}>&#9881;</button>
          <button className="sidebar-btn" tabIndex={-1} onMouseDown={preventButtonFocus} onClick={handleNewProject} aria-label="New project" title={tooltipWithShortcut('New project', kb.newProject, isMac)}>+</button>
          <button
            ref={filterButtonRef}
            className={`sidebar-btn${hideDisconnected ? ' active' : ''}`}
            tabIndex={-1}
            onMouseDown={preventButtonFocus}
            onClick={toggleHideDisconnected}
            title={tooltipWithShortcut(filterLabel, kb[TOGGLE_CONNECTED_FILTER_ACTION], isMac)}
            aria-label={filterLabel}
            aria-pressed={hideDisconnected}
          >
            <FilterIcon />
          </button>
          <button
            className={`sidebar-btn${projectSearchOpen ? ' active' : ''}`}
            tabIndex={-1}
            onMouseDown={preventButtonFocus}
            onClick={toggleProjectSearch}
            title="Search projects"
            aria-label="Search projects"
            aria-pressed={projectSearchOpen}
          >
            <SearchIcon />
          </button>
        </span>
      </div>
      {projectSearchOpen && (
        <div className="sidebar-project-search-row">
          <input
            ref={projectSearchInputRef}
            className="sidebar-project-search-input"
            type="text"
            value={projectSearchQuery}
            onChange={(e) => setProjectSearchQuery(e.target.value)}
            onKeyDown={handleProjectSearchKeyDown}
            placeholder="Search projects…"
            aria-label="Search projects"
          />
          {searchHasNoMatches && !connectedListEmpty && (
            <div className="sidebar-feedback">
              <div role="status">No matching projects</div>
              <button type="button" onMouseDown={preventButtonFocus} onClick={clearProjectSearch}>
                Clear search
              </button>
              {visibleProjectIndices.length < projects.length && (
                <button type="button" onMouseDown={preventButtonFocus} onClick={showAllProjects}>
                  Show all projects
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <div className="sidebar-list">
        {connectedListEmpty && (
          <div className="sidebar-feedback sidebar-list-feedback">
            <div role="status">{projects.length > 0 ? 'No connected projects' : 'No projects yet'}</div>
            {projects.length > 0 && (
              <button type="button" onMouseDown={preventButtonFocus} onClick={showAllProjects}>
                Show all projects
              </button>
            )}
          </div>
        )}
        {visibleProjectIndices.map((i, visibleIndex) => {
          const proj = projects[i];
          const isOpen = proj.tabs.length > 0;
          const isDragging = dragId === proj.id;
          const isDragOver = dragOverIndex === i && dragId !== proj.id;
          const health = projectHealth(proj, connectionHealth);
          const connectionIssue = health && health.state !== 'healthy' ? health : null;
          const activityDescriptionId = `${descriptionPrefix}-activity-${proj.id}`;
          const connectionDescriptionId = `${descriptionPrefix}-connection-${proj.id}`;
          const isFlashing = flashingIds.has(proj.id);
          // A worktree child renders as an indented group member showing just its
          // branch (the parent project name is redundant — the group conveys it).
          const isWorktreeChild = !!proj.parentProjectId;
          const label = projectDisplayLabel(proj);
          const searchMatchIndex = projectSearchMatchById.get(proj.id) ?? -1;
          const isSearchMatch = searchMatchIndex !== -1;
          const isSearchCandidate = projectSearchCandidateId === proj.id;
          // Another worktree of the same parent follows → the guide line keeps
          // running past this child instead of ending at its elbow.
          const nextProj = projects[visibleProjectIndices[visibleIndex + 1]];
          const hasSiblingBelow =
            isWorktreeChild && !!nextProj && nextProj.parentProjectId === proj.parentProjectId;

          return (
            <div
              key={proj.id}
              ref={(element) => {
                if (element) projectRowRefs.current.set(proj.id, element);
                else projectRowRefs.current.delete(proj.id);
              }}
              className={`sidebar-item ${i === activeProjectIndex ? 'active' : ''} ${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''}${isFlashing ? ' health-flash' : ''}${isWorktreeChild ? ' worktree-child' : ''}${isWorktreeUnavailable(proj) ? ' worktree-missing' : ''}${hasSiblingBelow ? ' has-sibling-below' : ''}${isSearchMatch ? ' project-search-match' : ''}${isSearchCandidate ? ' project-search-candidate' : ''}`}
              onClick={() => { setActiveProject(i); if (projectSearchOpen) closeProjectSearch(false); }}
              tabIndex={0}
              role="group"
              aria-label={label}
              aria-describedby={connectionIssue ? `${activityDescriptionId} ${connectionDescriptionId}` : activityDescriptionId}
              data-open={isOpen}
              data-project-id={proj.id}
              onKeyDown={event => {
                if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
                if (isContextMenuKey(event) && !isWorktreeUnavailable(proj)) {
                  event.preventDefault();
                  const trigger = event.currentTarget;
                  const { left, bottom } = trigger.getBoundingClientRect();
                  setActiveProject(i);
                  if (projectSearchOpen) closeProjectSearch(false);
                  setContextMenu({ projectId: proj.id, x: left, y: bottom, trigger });
                } else if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.currentTarget.click();
                }
              }}
              onContextMenu={(e) => { if (isWorktreeUnavailable(proj)) { e.preventDefault(); return; } setActiveProject(i); if (projectSearchOpen) closeProjectSearch(false); handleContextMenu(e, i); }}
              draggable
              onDragStart={(e) => handleDragStart(e, i)}
              onDragOver={(e) => handleDragOver(e, i)}
              onDrop={(e) => handleDrop(e, i)}
              onDragEnd={handleDragEnd}
            >
              <span className="project-name-group">
                <span className="project-name" title={label}>
                  {isSearchMatch && label ? (
                    <>
                      {label.slice(0, searchMatchIndex)}
                      <mark className="project-search-match-text">
                        {label.slice(searchMatchIndex, searchMatchIndex + projectSearchQuery.length)}
                      </mark>
                      {label.slice(searchMatchIndex + projectSearchQuery.length)}
                    </>
                  ) : label}
                </span>
                {isWorktreeChild && proj.longTermWorktree && (
                  <span className="worktree-long-term-icon" role="img" aria-label="Long-term worktree" title="Long-term worktree">
                    <PinIcon />
                  </span>
                )}
                {!proj.parentProjectId && <WorktreeScanWarning projectId={proj.id} />}
              </span>
              <span className="project-row-status">
                <ProjectAgentActivity tabs={proj.tabs} lost={health?.state === 'dead'} descriptionId={activityDescriptionId} />
                {connectionIssue && <ProjectConnection health={connectionIssue} descriptionId={connectionDescriptionId} />}
              </span>
            </div>
          );
        })}
      </div>

      <ResizeSeparator
        className={`sidebar-resize-handle${resizeWidth !== null ? ' resizing' : ''}`}
        onMouseDown={startResize}
        label="Resize Projects"
        width={sidebarWidth} min={SIDEBAR_MIN_WIDTH} max={SIDEBAR_MAX_WIDTH} growToward="right"
        onResize={width => updateSettings({ sidebarWidth: width })}
      />

      {contextMenu && (() => {
        const proj = projects.find((p) => p.id === contextMenu.projectId);
        if (proj && isWorktreeUnavailable(proj)) return null;
        const isConnected = proj && proj.tabs.length > 0;
        const isInvalid = proj?.folderInvalid;
        const usedProjectWindows = [...projectWindows.values()].filter(window => window.detached).length;
        const limit = settings.maxProjectWindows ?? DEFAULT_MAX_PROJECT_WINDOWS;
        const windowLimitReached = usedProjectWindows >= limit;
        return (
          <div
            ref={menuRef}
            className={menuBesideProjectView ? `context-menu ${PROJECT_ACTIONS_MENU_CLASS}` : 'context-menu'}
            tabIndex={-1}
            role="group"
            aria-label="Project actions"
            onKeyDown={moveMenuFocus}
            onBlur={event => {
              if (contextMenu.trigger && !event.currentTarget.contains(event.relatedTarget)) setContextMenu(null);
            }}
            style={{
              top: menuPos?.top ?? contextMenu.y,
              left: menuPos?.left ?? contextMenu.x,
              maxWidth: menuBesideProjectView ? sidebarWidth - 2 * PROJECT_MENU_MARGIN : undefined,
            }}
          >
            {isConnected && menuProjectWindow && !menuProjectWindow.detached && (
              <button className="context-menu-item" disabled={windowLimitReached}
                title={windowLimitReached ? `Project Window limit reached (${usedProjectWindows} of ${limit})` : undefined}
                onClick={() => {
                  setContextMenu(null);
                  void window.shelfApi.projectWindow.detach(contextMenu.projectId)
                    .catch(error => window.shelfApi.dialog.warn('Could not open Project Window', String(error)));
                }}>
                Move Tabs to Project Window{windowLimitReached ? ` (${usedProjectWindows} of ${limit})` : ''}
              </button>
            )}
            {isConnected ? (
              <button
                className="context-menu-item"
                onClick={() => { emit(Events.DISCONNECT_PROJECT, contextMenu.projectId); setContextMenu(null); }}
              >
                Disconnect
              </button>
            ) : (
              <button
                className="context-menu-item"
                disabled={isInvalid}
                onClick={() => { emit(Events.CONNECT_PROJECT, contextMenu.projectId); setContextMenu(null); }}
              >
                Connect
              </button>
            )}
            {!proj?.parentProjectId && (
              <button
                className="context-menu-item"
                disabled={isInvalid}
                onClick={() => { emit(Events.CREATE_WORKTREE, contextMenu.projectId); setContextMenu(null); }}
              >
                New Worktree
              </button>
            )}
            <button
              className="context-menu-item"
              onClick={() => { void openShelfModal(SHELF_MODAL.editProject, contextMenu.projectId); setContextMenu(null); }}
            >
              Edit
            </button>
            <div className="context-menu-separator" />
            {proj?.parentProjectId ? (
              // A worktree child closes via Finish (ff merge-back) or Abandon
              // (discard) — both user-initiated (#lifecycle). Plain Remove would
              // orphan the git worktree + branch, so it's replaced here.
              <>
                <button
                  className="context-menu-item"
                  onClick={() => { emit(Events.WORKTREE_CLOSE, contextMenu.projectId, 'finish'); setContextMenu(null); }}
                >
                  Finish
                </button>
                <button
                  className="context-menu-item context-menu-item-danger"
                  disabled={proj.longTermWorktree}
                  onClick={() => { emit(Events.WORKTREE_CLOSE, contextMenu.projectId, 'abandon'); setContextMenu(null); }}
                >
                  Abandon
                </button>
              </>
            ) : (
              <button
                className="context-menu-item context-menu-item-danger"
                onClick={() => { emit(CONFIRM_REMOVE_EVENT, contextMenu.projectId); setContextMenu(null); }}
              >
                Remove
              </button>
            )}
          </div>
        );
      })()}
    </aside>
  );
}
