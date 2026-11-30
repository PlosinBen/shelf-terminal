import type { AutopilotPermissions } from '@shared/autopilot';

export function AutopilotGrants({ value, change, disabled }: {
  value: AutopilotPermissions;
  change: (value: AutopilotPermissions) => void;
  disabled?: boolean;
}) {
  const options = [
    ['attach', 'Assign existing worktree Agents'],
    ['merge', 'Fast-forward merge'], ['close', 'Remove integrated worktrees'],
  ] as const;
  return <fieldset disabled={disabled}><legend>Autopilot permissions</legend>
    <div className="autopilot-grant-options">{options.map(([key, label]) => <label className="worktree-startup-terminal-row" key={key}>
      <input type="checkbox" checked={value[key]} onChange={event => change({ ...value, [key]: event.target.checked })} />{label}
    </label>)}</div>
    {(value.merge || value.close) && <label>Target branch
      <input className="autopilot-grant-target" value={value.target} onChange={event => change({ ...value, target: event.target.value })} />
    </label>}
  </fieldset>;
}
