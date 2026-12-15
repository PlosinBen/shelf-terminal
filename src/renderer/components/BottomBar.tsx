import { workspaceControl } from '../utils/workspace-controls';
import { sshTargetLabel } from '@shared/ssh-target';
import React from 'react';
import { useStore, toggleProjectList, toggleRightSidebar } from '../store';
import { tooltipWithShortcut } from '../utils/format-keybinding';
import { isMac } from '../hooks/useKeybindings';
import { AgentIcon, PanelLeftIcon, NoteIcon, CodeIcon, SkillIcon, McpIcon, BackupIcon, RefreshIcon } from './icons';
import type { Connection } from '@shared/types';
import { connectionScopeKey } from '@shared/process-memory';
import { FooterMemory } from './MemoryDisplay';
import { useUpdateStatus } from '../store-update-status';
import { AttentionQueue } from './AttentionQueue';
import { SearchEverywhereButton } from './SearchEverywhereButton';
import { SEARCH_EVERYWHERE_ACTION } from '@shared/search-everywhere';
import { useTerminalDirectory } from '../terminal-location';
import type { ProjectView } from '../store-projects';
import type { ReadonlyDeep } from '@shared/projects';

const version = __APP_VERSION__;

// Dormant: the git-branch widget (display + switch/worktree-jump dropdown) was
// removed in the footer redesign because its refresh timing was unreliable
// (every read shelled out to the connector). The side-effect handler still
// lives in App.tsx listening for this event, so a future branch UX can re-wire
// by emitting SWITCH_BRANCH_EVENT again — no need to rebuild the switch logic.
export const SWITCH_BRANCH_EVENT = 'switch-branch';

function connectionLabel(conn: Connection): string {
  switch (conn.type) {
    case 'local': return 'local';
    case 'ssh': return sshTargetLabel(conn);
    case 'wsl': return `wsl: ${conn.distro}`;
    case 'docker': return `docker: ${conn.container}`;
  }
}

function UpdateFeedback() {
  const status = useUpdateStatus();
  const updater = window.shelfApi.updater;
  const { state } = status;
  const feedback = state === 'checking' ? 'Checking…'
    : state === 'latest' ? 'Up to date'
    : state === 'check-failed' ? 'Check failed'
    : '';
  const checkAction = state === 'checking' ? 'Checking for updates'
    : state === 'check-failed' ? 'Retry update check'
    : 'Check for updates';
  const percent = state === 'downloading' ? Math.round(Math.max(0, Math.min(100, status.percent))) : 0;

  return (
    <span className="bottom-bar-update">
      <span role="status">
        {feedback}
        {state === 'available' && <span className="sr-only">Update v{status.version} available</span>}
        {state === 'downloading' && <span className="sr-only">Downloading v{status.version}</span>}
        {state === 'downloaded' && <span className="sr-only">Update v{status.version} ready to install</span>}
      </span>
      {state === 'downloading' ? (
        <span className="bottom-bar-update-download">
          <progress
            className="bottom-bar-update-progress"
            aria-label={`Downloading v${status.version}`}
            title={`Downloading v${status.version}`}
            max={100}
            value={percent}
          />
          <span aria-hidden="true">{percent}%</span>
        </span>
      ) : state === 'available' || state === 'downloaded' ? (
        <button
          type="button"
          className={`bottom-bar-update-btn${state === 'downloaded' ? ' ready' : ''}`}
          title={`${state === 'available' ? 'Download' : 'Install'} v${status.version}`}
          aria-label={`${state === 'available' ? 'Download' : 'Install'} v${status.version}`}
          tabIndex={-1}
          onMouseDown={event => event.preventDefault()}
          onClick={() => state === 'available' ? updater.download() : updater.install()}
        >
          {state === 'available' ? 'Download' : 'Install'}
        </button>
      ) : (
        <button
          type="button"
          className="bottom-bar-update-btn"
          title={checkAction}
          aria-label={checkAction}
          tabIndex={-1}
          onMouseDown={event => event.preventDefault()}
          disabled={state === 'checking'}
          onClick={() => updater.check()}
        >
          {state === 'check-failed' ? 'Retry' : <RefreshIcon />}
        </button>
      )}
    </span>
  );
}

export function BottomBar() {
  const {
    projects,
    activeProjectIndex,
    sidebarVisible,
    autopilotVisible,
    autopilotAttention,
    notesVisible,
    gitVisible,
    skillsVisible,
    mcpVisible,
    backupVisible,
    devToolsVisible,
    settings,
  } = useStore();
  const kb = settings.keybindings;
  const proj = projects[activeProjectIndex] ?? null;

  return (
    <div className="bottom-bar">
      <BottomBarLocation project={proj} />
      {settings.showMemoryUsage && (
        <FooterMemory
          selectedConnectionScopeKey={proj ? connectionScopeKey(proj.connection) : undefined}
        />
      )}
      <div className="bottom-bar-right">
        {/* Group 1 — version + updater */}
        <span className="bottom-bar-group">
          <AttentionQueue isMac={isMac} />
          <span className="bottom-bar-version">v{version}</span>
          <UpdateFeedback />
        </span>

        <span className="bottom-bar-vsep" aria-hidden="true" />

        {/* Group 2 — Projects and Search Everywhere */}
        <span className="bottom-bar-group">
          <button
            className={`right-tab-btn${sidebarVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={sidebarVisible}
            tabIndex={-1}
            onClick={toggleProjectList}
            title={tooltipWithShortcut('Projects', kb.toggleProjectList, isMac)}
          >
            <PanelLeftIcon />
            <span className="sr-only">Projects</span>
          </button>
          <SearchEverywhereButton shortcut={kb[SEARCH_EVERYWHERE_ACTION]} />
        </span>

        <span className="bottom-bar-vsep" aria-hidden="true" />

        {/* Group 3 — right sidebar features */}
        <span className="bottom-bar-group">
          <button
            className={`right-tab-btn autopilot-entry${autopilotVisible ? ' active' : ''}`}
            {...workspaceControl}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('autopilot')}
            title={tooltipWithShortcut(autopilotAttention ? 'Autopilot · New worker' : 'Autopilot', kb.toggleAutopilot, isMac)}
            aria-label="Autopilot"
            aria-description={autopilotAttention ? 'New worker' : undefined}
            aria-pressed={autopilotVisible}
          >
            <AgentIcon />
            {autopilotAttention && <span className="autopilot-attention" aria-hidden="true" />}
          </button>
          <button
            className={`right-tab-btn${notesVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={notesVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('notes')}
            title={tooltipWithShortcut('Notes', kb.toggleNotes, isMac)}
          >
            <NoteIcon />
            <span className="sr-only">Notes</span>
          </button>
          <button
            className={`right-tab-btn${gitVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={gitVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('git')}
            title="Git"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
              <path d="M4 5.5v5m8-5v1A2.5 2.5 0 0 1 9.5 9H4" />
              <circle cx="4" cy="4" r="1.5" /><circle cx="4" cy="12" r="1.5" /><circle cx="12" cy="4" r="1.5" />
            </svg>
            <span className="sr-only">Git</span>
          </button>
          <button
            className={`right-tab-btn${skillsVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={skillsVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('skills')}
            title={tooltipWithShortcut('Skills', kb.toggleSkills, isMac)}
          >
            <SkillIcon />
            <span className="sr-only">Skills</span>
          </button>
          <button
            className={`right-tab-btn${mcpVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={mcpVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('mcp')}
            title={tooltipWithShortcut('MCP', kb.toggleMcp, isMac)}
          >
            <McpIcon />
            <span className="sr-only">MCP</span>
          </button>
          <button
            className={`right-tab-btn${backupVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={backupVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('backup')}
            title={tooltipWithShortcut('Backup', kb.toggleBackup, isMac)}
          >
            <BackupIcon />
            <span className="sr-only">Backup</span>
          </button>
          <button
            className={`right-tab-btn${devToolsVisible ? ' active' : ''}`}
            {...workspaceControl}
            aria-pressed={devToolsVisible}
            tabIndex={-1}
            onClick={() => toggleRightSidebar('devtools')}
            title={tooltipWithShortcut('Dev Tools', kb.toggleDevTools, isMac)}
          >
            <CodeIcon />
            <span className="sr-only">Dev Tools</span>
          </button>
        </span>
      </div>
    </div>
  );
}

export function BottomBarLocation({ project }: { project?: ReadonlyDeep<ProjectView> | null }) {
  const cwd = useTerminalDirectory(project);
  return (
    <div className="bottom-bar-left">
      {project && (
        <>
          <span className="bottom-bar-connection">{connectionLabel(project.connection)}</span>
          <span className="bottom-bar-separator">|</span>
          <span className="bottom-bar-path" title={cwd}>{cwd}</span>
        </>
      )}
    </div>
  );
}
