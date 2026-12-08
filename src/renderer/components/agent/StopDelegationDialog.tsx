import { useLayoutEffect, useRef } from 'react';
import { buildThemeVars, getTheme } from '../../themes';

export function StopDelegationDialog({ worker, themeName, interfaceFontFamily }: {
  worker: string;
  themeName: string;
  interfaceFontFamily: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    style.setProperty('--font-interface', interfaceFontFamily);
    for (const [name, value] of Object.entries(buildThemeVars(getTheme(themeName)))) {
      style.setProperty(name, value);
    }
    dialog.current?.showModal();
  }, [themeName, interfaceFontFamily]);
  const resolve = (confirmed: boolean) => window.shelfApi.dialog.resolveStopDelegation(confirmed);
  return <dialog ref={dialog} className="autopilot-stop-dialog" aria-labelledby="stop-delegation-title"
    onCancel={event => {
      event.preventDefault();
      resolve(false);
    }}>
    <header className="settings-header" id="stop-delegation-title">Stop delegation for {worker}?</header>
    <div className="worktree-gate-body"><p>Current work will continue. Pending reports will stay available.</p></div>
    <footer className="project-edit-footer">
      <button type="button" className="conn-btn conn-btn-cancel" autoFocus onClick={() => resolve(false)}>Cancel</button>
      <button type="button" className="conn-btn conn-btn-danger" onClick={() => resolve(true)}>Stop delegation</button>
    </footer>
  </dialog>;
}
