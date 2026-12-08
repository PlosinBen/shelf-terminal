import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StopDelegationDialog } from './components/agent/StopDelegationDialog';
import { STOP_DELEGATION_DIALOG_PARAM } from '@shared/stop-delegation-dialog';
import { initializeRendererSettings } from './renderer-settings';
import { handleWorkspaceTab } from './utils/workspace-tab';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/settings.css';
import './styles/workspace-controls.css';
import './styles/agent.css';
import './styles/panels.css';
import './styles/overlays.css';

async function startRenderer() {
  const worker = new URLSearchParams(location.search).get(STOP_DELEGATION_DIALOG_PARAM);
  if (worker) document.documentElement.classList.add('stop-delegation-window');
  await initializeRendererSettings();
  const root = createRoot(document.getElementById('root')!);
  if (worker) {
    root.render(<StopDelegationDialog worker={worker} />);
  } else {
    window.addEventListener('keydown', handleWorkspaceTab);
    root.render(<App />);
  }
}

void startRenderer();
