import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS as defaults } from './defaults';
import { mergeSettingsDraft } from './settings-draft';

describe('mergeSettingsDraft', () => {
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

  it('keeps optional provider configurations complete when a draft edits a deleted configuration', () => {
    const baseline = { ...defaults, pmProvider: { provider: 'openai' as const, apiKey: 'opening', model: 'opening' } };
    const draft = { ...baseline, pmProvider: { ...baseline.pmProvider, apiKey: '' } };
    expect(mergeSettingsDraft(baseline, draft, defaults).pmProvider).toEqual({
      provider: 'openai', apiKey: '', model: 'opening',
    });
  });
});
