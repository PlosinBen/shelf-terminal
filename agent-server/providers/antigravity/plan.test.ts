import { describe, expect, it } from 'vitest';
import { projectUpdateSteps, UPDATE_STEPS_TITLE } from './plan';

describe('Antigravity update_steps snapshots', () => {
  it('renders the five step statuses in source order', () => {
    const steps = [
      { title: 'Inspect', status: 'done' },
      { title: 'Implement', status: 'in_progress' },
      { title: 'Verify', status: 'pending' },
      { title: 'Publish', status: 'skipped' },
      { title: 'Retry', status: 'failed' },
    ];
    expect(projectUpdateSteps(UPDATE_STEPS_TITLE, { steps })).toBe(
      '- [x] Inspect\n- [~] Implement\n- [ ] Verify\n- [-] Publish\n- [!] Retry',
    );
    expect(projectUpdateSteps(UPDATE_STEPS_TITLE, { steps: [] })).toBe('');
  });

  it.each([undefined, null, {}, { steps: {} }, { steps: [null] },
    { steps: [{ title: 'Inspect' }] }, { steps: [{ title: 'Inspect', status: 'unknown' }] }])(
    'suppresses incomplete or malformed snapshots (%j)', input => {
      expect(projectUpdateSteps(UPDATE_STEPS_TITLE, input)).toBeNull();
    },
  );

  it('leaves similarly named tools and ordinary steps arguments in the timeline', () => {
    expect(projectUpdateSteps('Run update_steps_backup', { steps: [] })).toBeUndefined();
    expect(projectUpdateSteps('Run another_tool', { steps: [] })).toBeUndefined();
  });
});
