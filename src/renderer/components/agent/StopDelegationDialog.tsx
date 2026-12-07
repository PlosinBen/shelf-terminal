import { useLayoutEffect, useRef } from 'react';
import { buildThemeVars, getTheme } from '../../themes';

export function StopDelegationDialog({ worker, themeName }: { worker: string; themeName: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    for (const [name, value] of Object.entries(buildThemeVars(getTheme(themeName)))) {
      document.documentElement.style.setProperty(name, value);
    }
    dialog.current?.showModal();
  }, [themeName]);
  const resolve = (confirmed: boolean) => window.shelfApi.dialog.resolveStopDelegation(confirmed);
  return <dialog ref={dialog} className="autopilot-stop-dialog" aria-labelledby="stop-delegation-title"
    onCancel={event => {
      event.preventDefault();
      resolve(false);
    }}>
    <strong id="stop-delegation-title">Stop delegation for {worker}?</strong>
    <p>Current work will continue. Pending reports will stay available.</p>
    <div className="autopilot-stop-actions">
      <button type="button" className="delegation-button" autoFocus onClick={() => resolve(false)}>Cancel</button>
      <button type="button" className="delegation-button delegation-stop" onClick={() => resolve(true)}>Stop delegation</button>
    </div>
  </dialog>;
}
