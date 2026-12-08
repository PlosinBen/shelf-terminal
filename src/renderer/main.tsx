import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StopDelegationDialog } from './components/agent/StopDelegationDialog';
import { STOP_DELEGATION_DIALOG_PARAM, STOP_DELEGATION_INTERFACE_FONT_PARAM, STOP_DELEGATION_THEME_PARAM } from '@shared/stop-delegation-dialog';
import { handleWorkspaceTab } from './utils/workspace-tab';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/settings.css';
import './styles/workspace-controls.css';
import './styles/agent.css';
import './styles/panels.css';
import './styles/overlays.css';

const root = createRoot(document.getElementById('root')!);
const query = new URLSearchParams(location.search);
const worker = query.get(STOP_DELEGATION_DIALOG_PARAM);
if (worker) {
  document.documentElement.classList.add('stop-delegation-window');
  root.render(<StopDelegationDialog worker={worker} themeName={query.get(STOP_DELEGATION_THEME_PARAM) ?? ''}
    interfaceFontFamily={query.get(STOP_DELEGATION_INTERFACE_FONT_PARAM) ?? ''} />);
} else {
  window.addEventListener('keydown', handleWorkspaceTab);
  root.render(<App />);
}
