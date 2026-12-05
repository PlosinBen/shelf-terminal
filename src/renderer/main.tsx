import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { handleWorkspaceTab } from './utils/workspace-tab';
import './styles/tokens.css';
import './styles/global.css';

window.addEventListener('keydown', handleWorkspaceTab);

const root = createRoot(document.getElementById('root')!);
root.render(<App />);
