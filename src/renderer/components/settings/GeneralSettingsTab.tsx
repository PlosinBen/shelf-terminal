import React from 'react';
import { themes } from '../../themes';
import { FontSettings } from './FontSettings';
import type { AppSettings, LogLevel } from '@shared/types';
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
      <div className="settings-section-title">Appearance</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="settings-theme">Theme</label>
        <select
          id="settings-theme"
          className="settings-select"
          value={draft.themeName}
          onChange={(e) => updateDraft({ themeName: e.target.value })}
        >
          {themes.map((t) => (
            <option key={t.name} value={t.name}>{t.label}</option>
          ))}
        </select>
      </div>

      <FontSettings draft={draft} updateDraft={updateDraft} />
      <div className="settings-divider" />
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
          onChange={(e) => { updateDraft({ defaultLocalPath: e.target.value || undefined }); setPathError(null); }}
          placeholder="~ (home directory)"
        />
        {pathError && <div id="default-local-path-error" className="settings-path-error">{pathError}</div>}
      </div>

      <div className="settings-group">
        <label className="settings-label" htmlFor="default-max-tabs">Default Max Tabs</label>
        <input
          id="default-max-tabs"
          className="settings-input"
          type="number"
          min={1}
          max={20}
          value={draft.defaultMaxTabs}
          onChange={(e) => updateDraft({ defaultMaxTabs: Number(e.target.value) })}
        />
      </div>

      <div className="settings-divider" />
      <div className="settings-section-title">File Uploads</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="max-upload-size">Max Upload Size (MB)</label>
        <input
          id="max-upload-size"
          className="settings-input"
          type="number"
          min={1}
          max={2048}
          value={draft.maxUploadSizeMB}
          onChange={(e) => updateDraft({ maxUploadSizeMB: Number(e.target.value) })}
        />
      </div>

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
            className="conn-btn conn-btn-cancel"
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
