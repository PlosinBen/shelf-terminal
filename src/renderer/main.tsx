import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { handleWorkspaceTab } from './utils/workspace-tab';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/settings.css';
import './styles/workspace-controls.css';
import './styles/agent.css';
import './styles/panels.css';
import './styles/overlays.css';

window.addEventListener('keydown', handleWorkspaceTab);

const root = createRoot(document.getElementById('root')!);
root.render(<App />);
