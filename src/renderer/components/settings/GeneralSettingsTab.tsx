import { SettingsNumberField } from './SettingsNumberField';
import React from 'react';
import type { AppSettings, LogLevel } from '@shared/types';
import { LOCAL_WINDOWS_TERMINAL_SHELL, validLocalWindowsTerminalShell } from '@shared/terminal-shell';
import { formatBytes } from '../../utils/format-bytes';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
  pathInputRef: React.RefObject<HTMLInputElement | null>;
  pathError: string | null;
  setPathError: (v: string | null) => void;
  logsPath: string;
  logsSize: { totalBytes: number; fileCount: number } | null;
  refreshLogsSize: () => void;
}

export function GeneralSettingsTab({ draft, updateDraft, pathInputRef, pathError, setPathError, logsPath, logsSize, refreshLogsSize }: Props) {
  return (
    <>
      <div className="settings-section-title">Project Defaults</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="default-local-path">Default Local Path</label>
        <input
          id="default-local-path"
          ref={pathInputRef}
          aria-invalid={Boolean(pathError)}
          aria-describedby={pathError ? "default-local-path-error" : undefined}
          className="settings-input settings-input-wide"
          type="text"
          value={draft.defaultLocalPath || ''}
          onChange={(e) => {
            updateDraft({ defaultLocalPath: e.target.value || undefined });
            if (!e.target.value) setPathError(null);
          }}
          placeholder="~ (home directory)"
        />
        {pathError && <div id="default-local-path-error" className="settings-path-error">{pathError}</div>}
      </div>

      <SettingsNumberField field="defaultMaxTabs" draft={draft} updateDraft={updateDraft} />
      <SettingsNumberField field="maxProjectWindows" draft={draft} updateDraft={updateDraft} />

      <div className="settings-group">
        <label className="settings-label" htmlFor="local-windows-terminal-shell">Local Windows Default Terminal</label>
        <select
          id="local-windows-terminal-shell"
          className="settings-select"
          aria-describedby="local-windows-terminal-shell-hint"
          value={draft.localWindowsTerminalShell ?? LOCAL_WINDOWS_TERMINAL_SHELL.auto}
          onChange={({ currentTarget: { value } }) => {
            if (validLocalWindowsTerminalShell(value)) updateDraft({ localWindowsTerminalShell: value });
          }}
        >
          <option value={LOCAL_WINDOWS_TERMINAL_SHELL.auto}>Auto</option>
          <option value={LOCAL_WINDOWS_TERMINAL_SHELL.pwsh}>PowerShell 7 (pwsh)</option>
          <option value={LOCAL_WINDOWS_TERMINAL_SHELL.powershell}>Windows PowerShell (powershell.exe)</option>
          <option value={LOCAL_WINDOWS_TERMINAL_SHELL.cmd}>Command Prompt (cmd.exe)</option>
        </select>
      </div>
      <div id="local-windows-terminal-shell-hint" className="settings-hint settings-field-hint">
        Applies only to new Local Windows Terminal tabs without a project override. Auto checks pwsh.exe, powershell.exe, then cmd.exe.
      </div>

      <div className="settings-divider" />
      <div className="settings-section-title">File Uploads</div>
      <SettingsNumberField field="maxUploadSizeMB" draft={draft} updateDraft={updateDraft} />

      <div className="settings-divider" />
      <div className="settings-section-title">Notes</div>
      <SettingsNumberField field="notesTrashRetentionDays" draft={draft} updateDraft={updateDraft} />

      <div className="settings-divider" />
      <div className="settings-section-title">Diagnostics</div>
      <div className="settings-group">
        <label className="settings-checkbox">
          <input
            type="checkbox"
            checked={draft.showMemoryUsage}
            onChange={(e) => updateDraft({ showMemoryUsage: e.target.checked })}
          />
          {' '}Show memory usage
        </label>
      </div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="log-level">Log Level</label>
        <select
          id="log-level"
          className="settings-select"
          value={draft.logLevel}
          onChange={(e) => updateDraft({ logLevel: e.target.value as LogLevel })}
        >
          <option value="off">Off</option>
          <option value="error">Error</option>
          <option value="warn">Warn</option>
          <option value="info">Info</option>
          <option value="debug">Debug</option>
        </select>
      </div>
      <div className="settings-group settings-logs">
        <span className="settings-label">Log files</span>
        <div className="settings-log-details">
          <span className="settings-logs-size">
            {logsSize === null
              ? '…'
              : `${formatBytes(logsSize.totalBytes)} · ${logsSize.fileCount} ${logsSize.fileCount === 1 ? 'file' : 'files'}`}
          </span>
          <div className="settings-log-path">{logsPath}</div>
          <button
            className="conn-btn"
            aria-describedby="clear-logs-hint"
            onClick={async () => {
              await window.shelfApi.logs.clear();
              refreshLogsSize();
            }}
          >
            Clear Logs
          </button>
          <div id="clear-logs-hint">Clearing logs takes effect immediately.</div>
        </div>
      </div>
    </>
  );
}
