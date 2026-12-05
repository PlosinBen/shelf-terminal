import React, { useId, useRef, useState } from 'react';
import { tabFieldScope } from '../../utils/workspace-tab';
import type { AppSettings, ProviderModel } from '@shared/types';
import { PM_PROVIDERS, AGENT_PROVIDER_REGISTRY } from '@shared/types';
import { formatContextWindow } from './helpers';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function ModelsSettingsTab({ draft, updateDraft }: Props) {
  return (
    <>
      <div className="settings-section-title">Model Catalog</div>
      <div className="project-edit-hint">Custom entries appear in PM Agent and Claude pickers. Built-in entries are listed for reference.</div>
      {[...PM_PROVIDERS, ...AGENT_PROVIDER_REGISTRY].map((p) => (
        <ProviderModelsSection
          key={p.id}
          provider={p}
          customModels={draft.providerModels?.[p.id] ?? []}
          onChange={(models) => {
            const next = { ...draft.providerModels };
            if (models.length > 0) next[p.id] = models;
            else delete next[p.id];
            updateDraft({ providerModels: Object.keys(next).length > 0 ? next : undefined });
          }}
        />
      ))}
    </>
  );
}

function ProviderModelsSection({ provider, customModels, onChange }: {
  provider: { id: string; label: string; models: ProviderModel[] };
  customModels: ProviderModel[];
  onChange: (models: ProviderModel[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [newId, setNewId] = useState('');
  const [newCtx, setNewCtx] = useState('128000');
  const [newReasoning, setNewReasoning] = useState(false);

  const [attempted, setAttempted] = useState(false);
  const idInput = useRef<HTMLInputElement>(null);
  const contextInput = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const id = newId.trim();
  const ctx = newCtx === '' ? NaN : Number(newCtx);
  const builtIn = provider.models.some(model => model.id === id);
  const issue = !id ? { field: 'id', message: 'Enter a model ID.' }
    : builtIn ? { field: 'id', message: 'This model ID is built in. Enter a different model ID.' }
    : !Number.isSafeInteger(ctx) || ctx < 1
      ? { field: 'context', message: 'Enter a positive whole number for the context window.' }
      : undefined;

  const closeAdd = () => {
    setAdding(false);
    setAttempted(false);
  };

  const handleAdd = () => {
    if (issue) {
      setAttempted(true);
      (issue.field === 'id' ? idInput : contextInput).current?.focus();
      return;
    }
    const entry: ProviderModel = { id, contextWindow: ctx, ...(newReasoning ? { reasoning: true } : {}) };
    const list = [...customModels];
    const idx = list.findIndex((m) => m.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    onChange(list);
    setNewId('');
    setNewCtx('128000');
    setNewReasoning(false);
    closeAdd();
  };

  const handleRemove = (modelId: string) => {
    onChange(customModels.filter((m) => m.id !== modelId));
  };

  return (
    <div className="settings-group" style={{ alignItems: 'flex-start' }}>
      <label className="settings-label" style={{ paddingTop: 3 }}>{provider.label}</label>
      <div className="custom-models-list" style={{ flex: 1 }}>
        {provider.models.map((m) => (
          <div key={m.id} className="custom-model-row">
            <span className="custom-model-id">{m.id}{m.reasoning && <span className="custom-model-reasoning">reasoning</span>}</span>
            <span className="custom-model-ctx">{m.contextWindow ? formatContextWindow(m.contextWindow) : '—'}</span>
          </div>
        ))}
        {customModels.map((m) => (
          <div key={`custom-${m.id}`} className="custom-model-row">
            <span className="custom-model-id">{m.id}{m.reasoning && <span className="custom-model-reasoning">reasoning</span>}</span>
            <span className="custom-model-ctx">{m.contextWindow ? formatContextWindow(m.contextWindow) : '—'}</span>
            {provider.models.some(model => model.id === m.id) && <span className="settings-hint">Custom override</span>}
            <button className="default-tab-remove" onClick={() => handleRemove(m.id)}
              aria-label={`Remove custom model ${m.id}`} title="Remove">×</button>
          </div>
        ))}
        {adding ? (
          <div className="custom-model-add-form" {...tabFieldScope}>
            <div className="custom-model-add-row">
              <input ref={idInput} className="settings-input" type="text" value={newId}
                onChange={e => setNewId(e.target.value)} aria-label="Model ID" placeholder="model-id" style={{ flex: 1 }}
                aria-invalid={attempted && issue?.field === 'id' || undefined}
                aria-describedby={attempted && issue?.field === 'id' ? errorId : undefined} />
              <input ref={contextInput} className="settings-input" type="number" min={1} step={1} value={newCtx}
                onChange={e => setNewCtx(e.target.value)} aria-label="Context window" placeholder="context window" style={{ width: 100 }}
                aria-invalid={attempted && issue?.field === 'context' || undefined}
                aria-describedby={attempted && issue?.field === 'context' ? errorId : undefined} />
            </div>
            <div className="custom-model-add-row">
              <label className="settings-checkbox"><input type="checkbox" checked={newReasoning} onChange={(e) => setNewReasoning(e.target.checked)} /> Reasoning</label>
            </div>
            {attempted && issue && <div id={errorId} className="settings-path-error" role="alert">{issue.message}</div>}
            <div className="custom-model-add-row">
              <button className="conn-btn conn-btn-cancel" onClick={closeAdd}>Cancel</button>
              <button className="conn-btn conn-btn-next" onClick={handleAdd}>Add</button>
            </div>
          </div>
        ) : (
          <button className="default-tab-add" onClick={() => setAdding(true)}>+ Add Model</button>
        )}
      </div>
    </div>
  );
}
