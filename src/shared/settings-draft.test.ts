import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS as defaults } from './defaults';
import { mergeSettingsDraft } from './settings-draft';

describe('mergeSettingsDraft', () => {
  it('preserves a concurrent consultation preference when the draft leaves a previously blank field blank', () => {
    const draft = { ...defaults, consultationDefaults: { codex: { model: '' } } };
    const latest = { ...defaults, consultationDefaults: { codex: { model: 'concurrent' } } };
    expect(mergeSettingsDraft(defaults, draft, latest)).toBe(latest);
  });

  it('clears a consultation preference while preserving concurrent preferences for both providers', () => {
    const base = { ...defaults, consultationDefaults: { codex: { effort: 'low' } } };
    const draft = { ...base, consultationDefaults: { codex: { effort: ' ' } } };
    const latest = { ...base, consultationDefaults: { codex: { effort: 'high', model: 'concurrent' }, claude: { model: 'other' } } };
    expect(mergeSettingsDraft(base, draft, latest).consultationDefaults).toEqual({
      codex: { model: 'concurrent' }, claude: { model: 'other' },
    });
    expect(mergeSettingsDraft(base, draft, base)).not.toHaveProperty('consultationDefaults');
  });
  it('preserves the latest snapshot for an unchanged draft, including equivalent catalog arrays', () => {
    const baseline = { ...defaults, providerModels: { claude: [{ id: 'opening' }] } };
    const draft = { ...baseline, providerModels: { claude: [{ id: 'opening' }] } };
    const latest = { ...baseline, pmActive: false, providerModels: { claude: [{ id: 'background' }] } };
    expect(mergeSettingsDraft(baseline, draft, latest)).toBe(latest);
  });

  it('clears the last opening provider catalog while preserving a concurrently added provider', () => {
    const baseline = { ...defaults, providerModels: { claude: [{ id: 'remove-me' }] } };
    const draft = { ...baseline, providerModels: undefined };
    const latest = { ...baseline, providerModels: { claude: [{ id: 'conflict' }], openai: [{ id: 'keep-me' }] } };
    expect(mergeSettingsDraft(baseline, draft, latest).providerModels).toEqual({ openai: [{ id: 'keep-me' }] });
    expect(mergeSettingsDraft(baseline, draft, baseline)).not.toHaveProperty('providerModels');
  });

  it('merges edits to a newly added provider preference alongside concurrent fields', () => {
    const draft = { ...defaults, workerDefaults: { claude: { model: 'chosen' } } };
    const latest = { ...defaults, workerDefaults: { claude: { model: 'conflict', effort: 'low' } } };
    expect(mergeSettingsDraft(defaults, draft, latest).workerDefaults).toEqual({
      claude: { model: 'chosen', effort: 'low' },
    });
  });

  it('does not restore settings removed in the background when editing sibling fields', () => {
    const baseline = { ...defaults, workerDefaults: { claude: { model: 'opening', effort: 'low' } } };
    const draft = { ...baseline, workerDefaults: { claude: { model: 'chosen', effort: 'low' } } };
    expect(mergeSettingsDraft(baseline, draft, defaults).workerDefaults).toEqual({ claude: { model: 'chosen' } });
  });

});
