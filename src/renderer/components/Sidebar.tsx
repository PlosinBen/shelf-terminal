import { DEFAULT_MAX_PROJECT_WINDOWS } from '@shared/defaults';
import { getDetachedProjects } from '../project-window-state';
import { ResizeSeparator } from './ResizeSeparator';
import { canReorderProject } from '@shared/projects';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION } from '@shared/project-mutations';
import { isWorktreeUnavailable } from '@shared/worktree';
import { WorktreeScanWarning } from './WorktreeScanWarning';
import React, { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import {
  useStore,
  useConnectionHealth,
  toggleSettings,
  setEditingProjectById,
  projectDisplayLabel,
  setActiveProject,
  updateSettings,
  projectHealth,
  HEALTH_RANK,
  toggleHideDisconnected,
  showProjectNotice,
  type ReadonlyProjectRuntime,
} from '../store';
import type { ConnectionHealth, ConnectionHealthState } from '@shared/types';
import { emit, emitUpdateProject, Events } from '../events';
import { tooltipWithShortcut } from '../utils/format-keybinding';
import { isMac } from '../hooks/useKeybindings';
import { TOGGLE_CONNECTED_FILTER_ACTION } from '@shared/types';
import { computeVisibleProjectIndices } from '../project-grouping';
import { ConnectionPlugIcon, FilterIcon, LockIcon, PinIcon } from './icons';
import { clampMenuPosition } from '../menu-position';
import { isContextMenuKey, moveMenuFocus, useKeyboardMenuFocus } from '../utils/renderer-overlay';
import { AGENT_ACTIVITY, useAgentActivity } from '../agentTabStore';
import { useDelegations } from '../delegationStore';
import { useWorkerWorkNotes } from './WorkNoteLinks';
import { openWorkNote } from '../work-note-navigation';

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
  tabs, lost, child, descriptionId,
}: {
  tabs: ReadonlyProjectRuntime['tabs'];
  lost: boolean;
  child: boolean;
  descriptionId: string;
}) {
  const agents = useMemo(() => lost ? [] : tabs.filter(tab => tab.type === 'agent'), [tabs, lost]);
  const ids = useMemo(() => agents.map(tab => tab.id), [agents]);
  const activity = useAgentActivity(ids);
  const running = [...activity].filter(state => state === AGENT_ACTIVITY.running).length;
  const idle = [...activity].filter(state => state === AGENT_ACTIVITY.idle).length;
  const total = running + idle;
  const status = running ? (idle ? 'mixed' : 'running') : 'idle';

  return (
    <>
      {child
        ? <span className="project-agent-dot" data-activity={total > 0 ? status : undefined} aria-hidden="true" />
        : total > 0 && <span className="project-agent-rail" data-activity={status} aria-hidden="true" />}
      <span className="project-status-tooltip project-agent-tooltip" id={descriptionId} role="tooltip">
        {agents.map((tab, index) => activity[index] !== AGENT_ACTIVITY.unavailable && (
          <span key={tab.id}>{tab.label} · {activity[index] === AGENT_ACTIVITY.running ? 'Running' : 'Idle'}</span>
        ))}
      </span>
      {!child && total > 1 && (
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
    activeProjectIndex,
    hideDisconnected,
    settings,
  } = useStore();
  const connectionHealth = useConnectionHealth();
  const descriptionPrefix = useId();
  const kb = settings.keybindings;
  const visibleProjectIndices = useMemo(
    () => computeVisibleProjectIndices(projects, hideDisconnected),
    [projects, hideDisconnected],
  );
  const filterLabel = hideDisconnected ? 'Show all projects' : 'Show connected only';
  const connectedListEmpty = hideDisconnected && visibleProjectIndices.length === 0;
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  // Live width while dragging the resize handle; null when not resizing (then the
  // persisted settings width applies). Committed to settings on mouse-up.
  const [resizeWidth, setResizeWidth] = useState<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => resizeCleanupRef.current?.(), []);
  const sidebarWidth = resizeWidth ?? settings.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH;
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ projectId: string; x: number; y: number; trigger?: HTMLElement; pickingNote?: boolean } | null>(null);
  const { tasks } = useDelegations();
  const workers = tasks.flatMap(task => task.workers);
  const menuWorkers = workers.filter(worker => worker.projectId === contextMenu?.projectId);
  const { notes: workNotes, error: workNoteError } = useWorkerWorkNotes(menuWorkers.length ? contextMenu?.projectId : undefined,
    menuWorkers.map(worker => worker.delegationId));
  const menuRef = useRef<HTMLDivElement>(null);
  useKeyboardMenuFocus(menuRef, contextMenu?.trigger);
  // Clamped on-screen position, measured after the menu mounts. Null until
  // measured → first paint falls back to the raw cursor position.
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);

  const showAllProjects = (event: React.MouseEvent<HTMLButtonElement>) => {
    toggleHideDisconnected();
    if (document.activeElement === event.currentTarget) filterButtonRef.current?.focus();
  };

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
    setMenuPos(
      clampMenuPosition(contextMenu.x, contextMenu.y, rect.width, rect.height, window.innerWidth, window.innerHeight, PROJECT_MENU_MARGIN),
    );
  }, [contextMenu, workNotes.length, workNoteError]);

  useEffect(() => {
    if (!contextMenu) return;
    // A pointer menu owns focus without arming its first action or restoring focus to the row.
    if (contextMenu.pickingNote) menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    else if (!contextMenu.trigger) menuRef.current?.focus({ preventScroll: true });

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
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('keydown', dismissOnEscape);
    };
  }, [contextMenu]);

  const handleContextMenu = (e: React.MouseEvent, index: number) => {
    e.preventDefault();
    const projectId = projects[index]?.id;
    if (!projectId) return;
    setContextMenu({ projectId, x: e.clientX, y: e.clientY });
  };

  const handleNewProject = () => {
    emit(Events.OPEN_FOLDER_PICKER);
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
  const canDropOn = (target: ReadonlyProjectRuntime) => {
    if (!dragSource || !canReorderProject(dragSource, target)) return false;
    const targetGroup = !dragSource.parentProjectId && target.parentProjectId
      ? projects.find(project => project.id === target.parentProjectId) ?? target
      : target;
    return Boolean(dragSource.pinned) === Boolean(targetGroup.pinned);
  };
  const handleDragOver = (e: React.DragEvent, index: number) => {
    if (!canDropOn(projects[index])) {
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
    if (dragSource && canDropOn(target)) {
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
          <button className="sidebar-btn" tabIndex={-1} onMouseDown={preventButtonFocus} onClick={() => toggleSettings()} aria-label="Settings" title={tooltipWithShortcut('Settings', kb.openSettings, isMac)}>&#9881;</button>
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
        </span>
      </div>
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
          // Another worktree of the same parent follows → the guide line keeps
          // running past this child instead of ending at its elbow.
          const nextProj = projects[visibleProjectIndices[visibleIndex + 1]];
          const hasSiblingBelow =
            isWorktreeChild && !!nextProj && nextProj.parentProjectId === proj.parentProjectId;

          return (
            <div
              key={proj.id}
              className={`sidebar-item ${i === activeProjectIndex ? 'active' : ''} ${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''}${isFlashing ? ' health-flash' : ''}${isWorktreeChild ? ' worktree-child' : ''}${isWorktreeUnavailable(proj) ? ' worktree-missing' : ''}${hasSiblingBelow ? ' has-sibling-below' : ''}`}
              onClick={event => {
                setActiveProject(i);
                if (event.detail > 0) event.currentTarget.blur();
              }}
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
                  if (!workers.some(worker => worker.projectId === proj.id)) setActiveProject(i);
                  setContextMenu({ projectId: proj.id, x: left, y: bottom, trigger });
                } else if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.currentTarget.click();
                }
              }}
              onContextMenu={e => {
                if (isWorktreeUnavailable(proj)) { e.preventDefault(); return; }
                if (!workers.some(worker => worker.projectId === proj.id)) setActiveProject(i);
                handleContextMenu(e, i);
              }}
              draggable
              onDragStart={(e) => handleDragStart(e, i)}
              onDragOver={(e) => handleDragOver(e, i)}
              onDrop={(e) => handleDrop(e, i)}
              onDragEnd={handleDragEnd}
            >
              {isWorktreeChild && proj.longTermWorktree && (
                <span className="worktree-long-term-icon" role="img" aria-label="Long-term worktree" title="Long-term worktree">
                  <LockIcon size={11} />
                </span>
              )}
              <span className="project-name-group">
                <span className="project-name" title={label}>
                  {label}
                </span>
                {!proj.parentProjectId && <WorktreeScanWarning projectId={proj.id} />}
              </span>
              <span className="project-row-status">
                {isWorktreeChild && connectionIssue && <ProjectConnection health={connectionIssue} descriptionId={connectionDescriptionId} />}
                {proj.pinned && (
                  <span className="project-pin-icon" role="img" aria-label="Pinned" title="Pinned">
                    <PinIcon size={isWorktreeChild ? 13 : 14} />
                  </span>
                )}
                <ProjectAgentActivity tabs={proj.tabs} lost={health?.state === 'dead'} child={isWorktreeChild} descriptionId={activityDescriptionId} />
                {!isWorktreeChild && connectionIssue && <ProjectConnection health={connectionIssue} descriptionId={connectionDescriptionId} />}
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
        if (!proj || isWorktreeUnavailable(proj)) return null;
        const isConnected = proj.tabs.length > 0;
        const isInvalid = proj.folderInvalid;
        const toggleProjectFlag = (field: typeof PROJECT_EDIT_FIELD.PINNED | typeof PROJECT_EDIT_FIELD.LONG_TERM_WORKTREE) => {
          const before = proj[field];
          emitUpdateProject(proj.id, {
            kind: PROJECT_MUTATION.EDIT,
            edits: [{ field, before, value: !before }],
          }, result => {
            if (!result.ok && 'conflicts' in result) {
              showProjectNotice({ projectId: proj.id, severity: 'warning', message: 'This project setting changed. Reopen the project menu to try again.' });
            }
          });
          setContextMenu(null);
        };
        return (
          <div
            ref={menuRef}
            className={contextMenu.pickingNote ? 'context-menu work-note-context-menu' : 'context-menu'}
            tabIndex={-1}
            role="group"
            aria-label={contextMenu.pickingNote ? 'Work Notes' : 'Project actions'}
            onKeyDown={moveMenuFocus}
            onBlur={event => {
              if (contextMenu.trigger && !event.currentTarget.contains(event.relatedTarget)) setContextMenu(null);
            }}
            style={{
              top: menuPos?.top ?? contextMenu.y,
              left: menuPos?.left ?? contextMenu.x,
            }}
          >
            {contextMenu.pickingNote ? <>
              {workNotes.map(({ assignment, title }) => <button key={assignment.assignmentId} className="context-menu-item"
                onClick={() => { setContextMenu(null); void openWorkNote(proj.id, assignment); }}>{title}</button>)}
              {!workNotes.length && <div role="status">No active Work Notes.</div>}
            </> : <>
            {workNotes.length > 0 && <button className="context-menu-item" onClick={() => {
              if (workNotes.length > 1) {
                setContextMenu({ ...contextMenu, pickingNote: true });
              } else {
                setContextMenu(null);
                void openWorkNote(proj.id, workNotes[0].assignment);
              }
            }}>Open Work Note{workNotes.length > 1 && <span aria-hidden="true"> ›</span>}</button>}
            {workNoteError && <div role="status">Work Notes unavailable.</div>}
            {getDetachedProjects().includes(contextMenu.projectId) ? (
              <button className="context-menu-item"
                onClick={() => { void window.shelfApi.projectWindow.returnToMain(contextMenu.projectId); setContextMenu(null); }}>
                Return to Main Window
              </button>
            ) : isConnected ? (
              <>
                <button className="context-menu-item"
                  onClick={() => { emit(Events.DISCONNECT_PROJECT, contextMenu.projectId); setContextMenu(null); }}>
                  Disconnect
                </button>
                <button className="context-menu-item"
                  disabled={getDetachedProjects().length >= (settings.maxProjectWindows ?? DEFAULT_MAX_PROJECT_WINDOWS)}
                  onClick={() => { emit(Events.OPEN_PROJECT_WINDOW, contextMenu.projectId); setContextMenu(null); }}>
                  Open in Project Window
                </button>
              </>
            ) : (
              <button className="context-menu-item" disabled={isInvalid}
                onClick={() => { emit(Events.CONNECT_PROJECT, contextMenu.projectId); setContextMenu(null); }}>
                Connect
              </button>
            )}
            {!proj.parentProjectId && (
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
              onClick={() => { setEditingProjectById(contextMenu.projectId); setContextMenu(null); }}
            >
              Edit
            </button>
            <button className="context-menu-item" onClick={() => toggleProjectFlag(PROJECT_EDIT_FIELD.PINNED)}>
              {proj.pinned ? 'Unpin' : 'Pin'} {proj.parentProjectId ? 'Worktree' : 'Project'}
            </button>
            {proj.parentProjectId && (
              <button className="context-menu-item" onClick={() => toggleProjectFlag(PROJECT_EDIT_FIELD.LONG_TERM_WORKTREE)}>
                {proj.longTermWorktree ? 'Unlock' : 'Lock'} Worktree
              </button>
            )}
            <div className="context-menu-separator" />
            {proj.parentProjectId ? (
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
                onClick={() => { emit(Events.CONFIRM_REMOVE_PROJECT, contextMenu.projectId); setContextMenu(null); }}
              >
                Remove
              </button>
            )}
            </>}
          </div>
        );
      })()}
    </aside>
  );
}
