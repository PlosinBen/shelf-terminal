import { ShelfModalSurface } from '../ShelfModalSurface';

export function StopDelegationDialog({ worker, resolve }: { worker: string; resolve: (confirmed: boolean) => void }) {
  const cancel = () => resolve(false);
  return <ShelfModalSurface labelledBy="stop-delegation-title" initialFocus=".conn-btn-cancel"
    dismiss={cancel} className="autopilot-stop-surface modal-centered">
    <div className="autopilot-stop-dialog" onKeyDown={event => {
      if (event.key !== 'Tab' || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      const buttons = [...event.currentTarget.querySelectorAll('button')];
      const index = buttons.findIndex(button => button === event.target);
      const step = event.shiftKey ? -1 : 1;
      event.preventDefault();
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }}>
      <header className="settings-header">
        <span id="stop-delegation-title">Stop delegation</span>
        <button type="button" className="settings-close" aria-label="Close Stop delegation" onClick={cancel}>×</button>
      </header>
      <div className="worktree-gate-body">
        <p className="autopilot-stop-worker">{worker}</p>
        <p>Current work will continue. Pending reports will stay available.</p>
      </div>
      <footer className="project-edit-footer">
        <button type="button" className="conn-btn conn-btn-cancel" onClick={cancel}>Cancel</button>
        <button type="button" className="conn-btn conn-btn-next" onClick={() => resolve(true)}>Stop delegation</button>
      </footer>
    </div>
  </ShelfModalSurface>;
}
