export const UPDATE_STEPS_TITLE = 'Run update_steps';

const stepMarkers = new Map([
  ['done', 'x'],
  ['in_progress', '~'],
  ['pending', ' '],
  ['skipped', '-'],
  ['failed', '!'],
]);

/** Antigravity sends whole checklist snapshots as tool inputs. */
export function projectUpdateSteps(title: string | null | undefined, input: unknown): string | null | undefined {
  if (title !== UPDATE_STEPS_TITLE) return undefined;
  if (!input || typeof input !== 'object' || !('steps' in input) || !Array.isArray(input.steps)) return null;

  const lines: string[] = [];
  for (const step of input.steps as unknown[]) {
    if (!step || typeof step !== 'object' || !('title' in step) || typeof step.title !== 'string'
        || !('status' in step) || typeof step.status !== 'string') return null;
    const marker = stepMarkers.get(step.status);
    if (marker === undefined) return null;
    lines.push(`- [${marker}] ${step.title}`);
  }
  return lines.join('\n');
}
