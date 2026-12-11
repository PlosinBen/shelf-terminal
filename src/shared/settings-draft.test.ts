import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS as defaults } from './defaults';
import { mergeSettingsDraft } from './settings-draft';

const profile = { id: 'review', name: 'Review', provider: 'codex', worker: true, consultant: true } as const;

describe('mergeSettingsDraft', () => {
  it('merges independent edits to one profile by ID', () => {
    const base = { ...defaults, agentProfiles: [profile] };
    const draft = { ...base, agentProfiles: [{ ...profile, name: 'Renamed' }] };
    const latest = { ...base, agentProfiles: [{ ...profile, effort: 'high' }] };
    expect(mergeSettingsDraft(base, draft, latest).agentProfiles).toEqual([{ ...profile, name: 'Renamed', effort: 'high' }]);
  });

  it('preserves deletion when the other editor changes the profile', () => {
    const base = { ...defaults, agentProfiles: [profile] };
    const edited = { ...base, agentProfiles: [{ ...profile, effort: 'high' }] };
    const deleted = { ...base, agentProfiles: [] };
    expect(mergeSettingsDraft(base, edited, deleted).agentProfiles).toEqual([]);
    expect(mergeSettingsDraft(base, deleted, edited).agentProfiles).toEqual([]);
  });

  it('rejects names that collide after merging independent additions', () => {
    const draft = { ...defaults, agentProfiles: [profile] };
    const latest = { ...defaults, agentProfiles: [{ ...profile, id: 'other', name: ' review ' }] };
    expect(() => mergeSettingsDraft(defaults, draft, latest)).toThrow('already exists');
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

});
