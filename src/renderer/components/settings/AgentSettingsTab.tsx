import React from 'react';
import { DEFAULT_AGENT_MESSAGE_GAP, DEFAULT_COMMAND_PREVIEW_LINES } from '@shared/defaults';
import type { AppSettings, AgentDisplayMode } from '@shared/types';
import { AGENT_DISPLAY_KEYS, DEFAULT_AGENT_DISPLAY } from '@shared/types';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function AgentSettingsTab({ draft, updateDraft }: Props) {
  return (
    <>
      <div className="settings-section-title">Display</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="command-preview-lines">Command output preview lines</label>
        <input id="command-preview-lines" className="settings-input" type="number" min={1} step={1}
          value={Number.isNaN(draft.commandPreviewLines) ? '' : draft.commandPreviewLines ?? DEFAULT_COMMAND_PREVIEW_LINES}
          onChange={e => updateDraft({ commandPreviewLines: e.target.valueAsNumber })} />
      </div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="agent-message-gap">Message spacing (px)</label>
        <input
          id="agent-message-gap"
          className="settings-input"
          type="number"
          min={0}
          step="any"
          value={Number.isNaN(draft.agentMessageGap) ? '' : draft.agentMessageGap ?? DEFAULT_AGENT_MESSAGE_GAP}
          onChange={(e) => updateDraft({ agentMessageGap: e.target.valueAsNumber })}
        />
      </div>
      <div className="settings-sub-hint">Space between messages, including nested messages. Enter a finite number of 0 or more.</div>
      {AGENT_DISPLAY_KEYS.map(({ key, label, hint }) => (
        <React.Fragment key={key}>
          <div className="settings-group">
            <label className="settings-label" htmlFor={`agent-display-${key}`}>{label}</label>
            <select
              id={`agent-display-${key}`}
              className="settings-select"
              value={draft.agentDisplay?.[key] ?? DEFAULT_AGENT_DISPLAY[key]}
              onChange={(e) => updateDraft({
                agentDisplay: { ...draft.agentDisplay, [key]: e.target.value as AgentDisplayMode },
              })}
            >
              <option value="collapsed">Collapsed</option>
              <option value="expanded">Expanded</option>
            </select>
          </div>
          {hint && <div className="settings-sub-hint">{hint}</div>}
        </React.Fragment>
      ))}

      <div className="settings-divider" />
      <div className="settings-section-title">History</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="in-memory-messages">In-Memory Messages</label>
        <input
          id="in-memory-messages"
          className="settings-input"
          type="number"
          min={50}
          max={10000}
          step={50}
          value={draft.agentInMemoryMaxMessages}
          onChange={(e) => updateDraft({ agentInMemoryMaxMessages: Number(e.target.value) })}
        />
      </div>
      <div className="settings-sub-hint">How many messages stay rendered. Higher values use more memory and slow input typing. Disk history is unbounded — older messages stay in IDB and (in future) can be loaded back on demand.</div>

      <div className="settings-group">
        <label className="settings-label" htmlFor="save-throttle">Save Throttle (ms)</label>
        <input
          id="save-throttle"
          className="settings-input"
          type="number"
          min={0}
          max={60000}
          step={500}
          value={draft.agentHistorySaveThrottleMs}
          onChange={(e) => updateDraft({ agentHistorySaveThrottleMs: Number(e.target.value) })}
        />
      </div>
      <div className="settings-sub-hint">How often the in-memory state flushes to disk. Lower = less data loss on crash, higher = fewer IDB writes.</div>

      <div className="settings-divider" />
      <div className="settings-section-title">Idle Sessions</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="idle-teardown">Idle Teardown (min)</label>
        <input
          id="idle-teardown"
          className="settings-input"
          type="number"
          min={0}
          max={180}
          step={1}
          value={draft.agentIdleTeardownMinutes ?? 0}
          onChange={(e) => updateDraft({ agentIdleTeardownMinutes: Math.max(0, Number(e.target.value) || 0) })}
        />
      </div>
      <div className="settings-sub-hint">Free memory by shutting down an agent tab's process after it sits idle this many minutes; the next message reconnects and resumes the same conversation (~2s). 0 = never (off). Applies to local/docker/wsl agents.</div>
    </>
  );
}
