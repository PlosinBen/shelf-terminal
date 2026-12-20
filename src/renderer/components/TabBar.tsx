import { PROJECT_MUTATION } from '@shared/project-mutations';
import type { WebOriginLabels } from '@shared/web-session';
import React, { useState, useRef, useEffect, useLayoutEffect, useId } from 'react';
import {
  useStore,
  getTabOpenBlockReason,
  setActiveTab,
  renameTab,
  reorderTabs,
  clearUnread,
  toggleMuted,
  setTabColor,
} from '../store';
import { emit, emitCloseTab, emitNewAgentTab, emitUpdateProject, Events } from '../events';
import { isAgentProvider, providerLabel, projectAgentProviderEntries, type AgentProvider } from '@shared/agent-providers';
import { AgentProviderIcon } from './AgentProviderIcon';
import { runtimeTabToTemplate } from '../tab-default-template';
import { clampMenuPosition } from '../menu-position';
import { isContextMenuKey, moveMenuFocus, useKeyboardMenuFocus } from '../utils/renderer-overlay';

function useMenuPosition(anchor: { x: number; y: number } | null) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!anchor || !menu) return;
    const position = () => {
      const { width, height } = menu.getBoundingClientRect();
      const { left, top } = clampMenuPosition(anchor.x, anchor.y, width, height, window.innerWidth, window.innerHeight);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [anchor]);
  return ref;
}

const TAB_COLORS = [
  { name: 'Red', hex: '#f38ba8' },
  { name: 'Orange', hex: '#fab387' },
  { name: 'Yellow', hex: '#f9e2af' },
  { name: 'Green', hex: '#a6e3a1' },
  { name: 'Teal', hex: '#94e2d5' },
  { name: 'Blue', hex: '#89b4fa' },
  { name: 'Purple', hex: '#cba6f7' },
  { name: 'Pink', hex: '#f5c2e7' },
];

export { TAB_COLORS };

export function TabBar() {
  const { projects, activeProjectIndex } = useStore();
  const project = projects[activeProjectIndex];
  const projectId = project?.id ?? null;
  const activeTabId = project?.tabs[project.activeTabIndex]?.id;
  const addDisabledReason = project && getTabOpenBlockReason(project);
  const addDescriptionId = useId();

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ index: number; x: number; y: number; trigger?: HTMLElement } | null>(null);
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; trigger?: HTMLElement } | null>(null);
  // Granted origins for THE ACTIVE PROJECT only (web-grants.json), surfaced as
  // one-click "reopen this internal service to log in" shortcuts under Web.
  // Fetched fresh each time the + menu opens (grants change out-of-band when the
  // user approves a web.fetch). Scoped by project id — never app-wide grants.
  const [webShortcuts, setWebShortcuts] = useState<{ origin: string; label?: string }[]>([]);
  const [consultationOwners, setConsultationOwners] = useState<string[]>([]);
  const agentProviders = addMenu ? projectAgentProviderEntries(project, import.meta.env.DEV) : [];
  const reopenableOwners = addMenu && project ? consultationOwners.flatMap<{ sessionId: string; provider: AgentProvider; label: string }>(sessionId => {
    const view = project.agentViews[sessionId];
    const provider = view?.provider;
    if (!isAgentProvider(provider) || project.tabs.some(tab => tab.sessionId === sessionId)) return [];
    return [{ sessionId, provider, label: view.name ?? providerLabel(provider) }];
  }) : [];
  const inputRef = useRef<HTMLInputElement>(null);
  const pointerTabFocus = useRef<{ trigger: HTMLButtonElement; previous: Element | null } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const menuRef = useMenuPosition(contextMenu);
  const addMenuRef = useMenuPosition(addDisabledReason ? null : addMenu);
  useKeyboardMenuFocus(menuRef, contextMenu?.trigger);
  useKeyboardMenuFocus(addMenuRef, addDisabledReason ? undefined : addMenu?.trigger);

  const openAddMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!projectId || addDisabledReason) return;
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    setContextMenu(null);
    setAddMenu({ x: left, y: bottom, trigger: event.type === 'click' && event.detail === 0 ? event.currentTarget : undefined });
    setWebShortcuts([]);
    setConsultationOwners([]);
  };

  useEffect(() => {
    if (!addMenu || !projectId || addDisabledReason) return;
    let current = true;
    void Promise.all([
      window.shelfApi.web.listGrants(),
      window.shelfApi.web.listOriginLabels().catch((error): WebOriginLabels => {
        console.warn('[web] could not list site names', error);
        return {};
      }),
    ])
      .then(([byProject, labels]) => {
        if (current) setWebShortcuts((byProject[projectId] ?? []).map(origin => ({ origin, label: labels[origin] })));
      })
      .catch(() => {
        if (current) setWebShortcuts([]);
      });
    void window.shelfApi.consultation.owners(projectId).then(owners => {
      if (current) setConsultationOwners(owners);
    }).catch(error => console.warn('[consultation] could not list saved Views', error));
    return () => { current = false; };
  }, [addMenu, projectId, addDisabledReason]);

  useEffect(() => {
    if (editingIndex !== null && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingIndex]);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    const active = activeTabRef.current;
    if (!strip || !active) return;
    const reveal = () => {
      const { left, right } = strip.getBoundingClientRect();
      const bounds = active.getBoundingClientRect();
      if (bounds.left < left) strip.scrollLeft += bounds.left - left;
      else if (bounds.right > right) strip.scrollLeft += Math.min(bounds.right - right, bounds.left - left);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [activeTabId, projectId, project?.activeTabIndex]);

  useEffect(() => {
    setAddMenu(null);
    setContextMenu(null);
  }, [projectId]);

  useEffect(() => {
    if (addDisabledReason) setAddMenu(null);
  }, [addDisabledReason]);

  useEffect(() => {
    if (!contextMenu && !addMenu) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenu(null);
      }
    };
    const dismissOnEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      e.preventDefault();
      setContextMenu(null);
      setAddMenu(null);
    };
    document.addEventListener('mousedown', handler);
    window.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('keydown', dismissOnEscape);
    };
  }, [contextMenu, addMenu, menuRef, addMenuRef]);

  if (!project) {
    return (
      <div className="tab-bar">
      </div>
    );
  }

  const handleNewTab = () => {
    if (projectId) emit(Events.NEW_TAB, projectId);
  };

  const handleCloseTab = (tabIndex: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (projectId) emitCloseTab(projectId, tabIndex);
  };

  const handleDoubleClick = (tabIndex: number) => {
    setEditingIndex(tabIndex);
    setEditValue(project.tabs[tabIndex].label);
  };

  const commitRename = () => {
    if (editingIndex !== null && editValue.trim()) {
      renameTab(activeProjectIndex, editingIndex, editValue.trim());
    }
    setEditingIndex(null);
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };

  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== toIndex) {
      reorderTabs(activeProjectIndex, dragIndex, toIndex);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const restorePointerTabFocus = () => {
    const origin = pointerTabFocus.current;
    pointerTabFocus.current = null;
    if (origin && document.activeElement === origin.trigger && origin.previous instanceof HTMLElement && origin.previous.isConnected) {
      origin.previous.focus({ preventScroll: true });
    }
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
    restorePointerTabFocus();
  };

  return (
    <div className="tab-bar">
      <div className="tab-strip" ref={stripRef} tabIndex={-1}>
        {project.tabs.map((tab, i) => {
          const isEditing = editingIndex === i;
          const isDragging = dragIndex === i;
          const isDragOver = dragOverIndex === i && dragIndex !== i;
          const isActive = i === project.activeTabIndex;
          const color = tab.color && /^#[0-9a-f]{6}$/i.test(tab.color) ? tab.color : undefined;
          const provider = tab.type === 'agent' && tab.sessionId
            ? project.agentViews[tab.sessionId]?.provider : undefined;
          const providerDescription = tab.type === 'agent'
            ? `Agent provider: ${isAgentProvider(provider) ? providerLabel(provider) : provider || 'Unknown'}`
            : undefined;
          const providerIcon = tab.type === 'agent' && (
            <span className="tab-agent-icon" title={providerDescription} aria-hidden="true">
              <AgentProviderIcon provider={provider} />
            </span>
          );

          return (
            <div
              key={tab.id}
              ref={isActive ? activeTabRef : undefined}
              className={`tab ${color ? 'tab-colored' : ''} ${tab.type === 'agent' ? 'tab-agent' : ''} ${isActive ? 'active' : ''} ${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''}`}
              style={color ? { '--tab-color': color } as React.CSSProperties : undefined}
              onDoubleClick={() => handleDoubleClick(i)}
              onContextMenu={(e) => {
                e.preventDefault();
                setAddMenu(null);
                setContextMenu({ index: i, x: e.clientX, y: e.clientY });
              }}
              draggable={!isEditing}
              onDragStart={(e) => handleDragStart(e, i)}
              onDragOver={(e) => handleDragOver(e, i)}
              onDrop={(e) => handleDrop(e, i)}
              onDragEnd={handleDragEnd}
            >
              {isEditing ? (
                <>
                  {providerIcon}
                  <input
                    ref={inputRef}
                    className="tab-rename-input" data-field-independent
                    aria-label="Tab name"
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setEditingIndex(null);
                    }}
                  />
                </>
              ) : (
                <button type="button" className="tab-activate" tabIndex={-1}
                  aria-label={tab.label} aria-description={providerDescription} aria-current={isActive || undefined}
                  onMouseDown={event => {
                    if (event.button === 0) {
                      pointerTabFocus.current = { trigger: event.currentTarget, previous: document.activeElement };
                    }
                  }}
                  onClick={event => {
                    clearUnread(activeProjectIndex, i);
                    setActiveTab(activeProjectIndex, i);
                    if (isActive && event.detail > 0) restorePointerTabFocus();
                    else pointerTabFocus.current = null;
                  }}
                  onKeyDown={event => {
                    if (!isContextMenuKey(event)) return;
                    event.preventDefault();
                    const trigger = event.currentTarget;
                    const { left, bottom } = trigger.getBoundingClientRect();
                    setAddMenu(null);
                    setContextMenu({ index: i, x: left, y: bottom, trigger });
                  }}>
                  {providerIcon}
                  <span className="tab-label" title={tab.label}>{tab.label}</span>
                  {tab.muted && <span className="tab-muted" title="Notifications muted">&#x1F515;</span>}
                  {tab.hasUnread && <span className="tab-badge" />}
                </button>
              )}
              <button
                className="tab-close"
                draggable={false}
                aria-label={`Close ${tab.label}`}
                tabIndex={-1}
                onClick={(e) => handleCloseTab(i, e)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        className="tab-add"
        onMouseDown={(e) => e.preventDefault()}
        onClick={openAddMenu}
        onContextMenu={openAddMenu}
        aria-label="New tab"
        aria-expanded={!!addMenu}
        aria-disabled={Boolean(addDisabledReason)}
        aria-describedby={addDisabledReason ? addDescriptionId : undefined}
        title={addDisabledReason ? undefined : 'New tab'}
      >
        +
      </button>
      {addDisabledReason && <span id={addDescriptionId} className="tab-add-tooltip" role="tooltip">
        {addDisabledReason}
      </span>}


      {contextMenu && (() => {
        const tab = project.tabs[contextMenu.index];
        if (!tab) return null;
        const template = runtimeTabToTemplate(tab);
        const existingAgentTemplate = tab.type === 'agent' && tab.provider
          ? project.defaultTabs.find((item) => item.kind === 'agent' && item.sessionId === tab.sessionId)
          : undefined;
        const saveDefaultDisabled = !template || Boolean(existingAgentTemplate);
        const saveDefaultLabel = existingAgentTemplate
          ? `Already saved as ${existingAgentTemplate.name}`
          : 'Save to Default';
        const saveDefaultTitle = !template
          ? 'Cannot save an Agent tab without a provider'
          : existingAgentTemplate
            ? `${existingAgentTemplate.name} already starts this Agent View`
            : 'Add this tab to Tabs on Connect';
        return (
          <div
            ref={menuRef}
            className="context-menu tab-menu"
            role="group"
            aria-label="Tab actions"
            onKeyDown={moveMenuFocus}
            onBlur={event => {
              if (contextMenu.trigger && !event.currentTarget.contains(event.relatedTarget)) setContextMenu(null);
            }}
          >
            <div className="context-menu-section">
              <span className="context-menu-label">Color</span>
              <div className="context-menu-colors">
                <button
                  className={`color-swatch color-swatch-none ${!tab.color ? 'active' : ''}`}
                  onClick={() => { setTabColor(activeProjectIndex, contextMenu.index, undefined); setContextMenu(null); }}
                  title="No color"
                />
                {TAB_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    className={`color-swatch ${tab.color === c.hex ? 'active' : ''}`}
                    style={{ backgroundColor: c.hex }}
                    onClick={() => { setTabColor(activeProjectIndex, contextMenu.index, c.hex); setContextMenu(null); }}
                    title={c.name}
                  />
                ))}
              </div>
            </div>
            <div className="context-menu-divider" />
            <button
              className="context-menu-item"
              onClick={() => { handleDoubleClick(contextMenu.index); setContextMenu(null); }}
            >
              Rename
            </button>
            <button
              className="context-menu-item"
              disabled={saveDefaultDisabled}
              title={saveDefaultTitle}
              onClick={() => {
                if (!template) {
                  console.error(`[tabs] cannot save malformed runtime tab ${tab.id} as a default`);
                  return;
                }
                if (existingAgentTemplate) return;
                emitUpdateProject(project.id, {
                  kind: PROJECT_MUTATION.APPEND_DEFAULT_TAB, tab: template,
                });
                setContextMenu(null);
              }}
            >
              {saveDefaultLabel}
            </button>
            <div className="context-menu-divider" />
            <button
              className="context-menu-item"
              onClick={() => { toggleMuted(activeProjectIndex, contextMenu.index); setContextMenu(null); }}
            >
              {tab.muted ? 'Unmute' : 'Mute'}
            </button>
            <button
              className="context-menu-item context-menu-item-danger"
              onClick={() => { if (projectId) emitCloseTab(projectId, contextMenu.index); setContextMenu(null); }}
            >
              Close
            </button>
          </div>
        );
      })()}

      {addMenu && !addDisabledReason && (
        <div
          ref={addMenuRef}
          className="context-menu tab-menu"
          role="group"
          aria-label="New tab types"
          onKeyDown={moveMenuFocus}
          onBlur={event => {
            if (addMenu.trigger && !event.currentTarget.contains(event.relatedTarget)) setAddMenu(null);
          }}
        >
          <button
            className="context-menu-item"
            onClick={() => { handleNewTab(); setAddMenu(null); }}
          >
            Terminal
          </button>
          <div className="context-menu-divider" />
          {(agentProviders.length > 0 || reopenableOwners.length > 0) && (
            <div className="context-menu-section context-menu-section-heading" aria-hidden="true">Agent</div>
          )}
          {agentProviders.map(([id, meta]) => (
            <button
              key={id}
              className="context-menu-item"
              onClick={() => { if (projectId) emitNewAgentTab(projectId, id); setAddMenu(null); }}
            >
              {meta.label}
            </button>
          ))}
          {reopenableOwners.map(({ sessionId, provider, label }) => (
            <button
              key={sessionId}
              className="context-menu-item"
              onClick={() => { emitNewAgentTab(project.id, provider, sessionId); setAddMenu(null); }}
            >
              Reopen {label}
            </button>
          ))}
          {(agentProviders.length > 0 || reopenableOwners.length > 0) && <div className="context-menu-divider" />}
          <button
            className="context-menu-item"
            onClick={() => { if (projectId) emit(Events.NEW_WEB_TAB, projectId); setAddMenu(null); }}
          >
            Web
          </button>
          {webShortcuts.map(({ origin, label }) => (
            <button
              key={origin}
              className="context-menu-item context-menu-item-web-origin"
              title={origin}
              onClick={() => { if (projectId) emit(Events.NEW_WEB_TAB, projectId, origin); setAddMenu(null); }}
            >
              {label ?? `Web (${origin})`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
