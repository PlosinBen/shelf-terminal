import type { TaskGrants } from '@shared/autopilot';

export function AutopilotGrants({ value, change }: { value: TaskGrants; change: (value: TaskGrants) => void }) {
  const options = [
    ['create', 'Create additional worktrees'], ['attach', 'Assign existing worktree Agents'],
    ['merge', 'Fast-forward merge'], ['close', 'Remove integrated worktrees'],
  ] as const;
  return <fieldset><legend>Task permissions</legend>
    {options.map(([key, label]) => <label className="worktree-startup-terminal-row" key={key}>
      <input type="checkbox" checked={value[key]} onChange={event => change({ ...value, [key]: event.target.checked })} />{label}
    </label>)}
    {(value.merge || value.close) && <label>Target branch
      <input value={value.target} onChange={event => change({ ...value, target: event.target.value })} />
    </label>}
  </fieldset>;
}
