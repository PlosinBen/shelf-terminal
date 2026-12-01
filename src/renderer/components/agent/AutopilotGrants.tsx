import { useId } from 'react';
import type { AutopilotPermissions } from '@shared/autopilot';
import { autopilotTargetIssue, type AutopilotBranches } from './autopilot-branches';

export function AutopilotGrants({ value, change, disabled, lookup, retry }: {
  value: AutopilotPermissions;
  change: (value: AutopilotPermissions) => void;
  disabled?: boolean;
  lookup: AutopilotBranches;
  retry: () => void;
}) {
  const issueId = useId();
  const issue = autopilotTargetIssue(value, lookup);
  const branches = lookup.status === 'ready' ? lookup.branches : [];
  const available = branches.some(branch => branch.name === value.target);
  const options = [
    ['attach', 'Assign existing worktree Agents'],
    ['merge', 'Fast-forward merge'], ['close', 'Remove integrated worktrees'],
  ] as const;
  return <fieldset disabled={disabled}><legend>Autopilot permissions</legend>
    <div className="autopilot-grant-options">{options.map(([key, label]) => <label className="worktree-startup-terminal-row" key={key}>
      <input type="checkbox" checked={value[key]} onChange={event => change({ ...value, [key]: event.target.checked })} />{label}
    </label>)}</div>
    {(value.merge || value.close) && <>
      <label>Target branch
        <select className="autopilot-grant-target" value={value.target} disabled={!branches.length}
          aria-describedby={issue ? issueId : undefined} onChange={event => change({ ...value, target: event.target.value })}>
          <option value="">Select a branch</option>
          {value.target && !available && <option value={value.target} disabled>{value.target}</option>}
          {branches.map(branch => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
        </select>
      </label>
      {issue && <div id={issueId} className="autopilot-grant-status" role="status">{issue}</div>}
      {(lookup.status === 'failed' || (lookup.status === 'ready' && !branches.length)) &&
        <button type="button" className="delegation-button" onClick={retry}>Retry branches</button>}
    </>}
  </fieldset>;
}
