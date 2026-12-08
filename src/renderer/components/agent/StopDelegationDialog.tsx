import { ShelfModalSurface } from '../ShelfModalSurface';

export function StopDelegationDialog({ worker, ready }: { worker: string; ready: () => void }) {
  const resolve = (confirmed: boolean) => window.shelfApi.dialog.resolveStopDelegation(confirmed);
  return <ShelfModalSurface labelledBy="stop-delegation-title" initialFocus=".conn-btn-cancel"
    dismiss={() => resolve(false)} ready={ready} className="autopilot-stop-surface">
    <div className="autopilot-stop-dialog">
      <header className="settings-header" id="stop-delegation-title">Stop delegation for {worker}?</header>
      <div className="worktree-gate-body"><p>Current work will continue. Pending reports will stay available.</p></div>
      <footer className="project-edit-footer">
        <button type="button" className="conn-btn conn-btn-cancel" autoFocus onClick={() => resolve(false)}>Cancel</button>
        <button type="button" className="conn-btn conn-btn-danger" onClick={() => resolve(true)}>Stop delegation</button>
      </footer>
    </div>
  </ShelfModalSurface>;
}
