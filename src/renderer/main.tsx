import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initializeRendererSettings } from './renderer-settings';
import { handleWorkspaceTab } from './utils/workspace-tab';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/settings.css';
import './styles/workspace-controls.css';
import './styles/agent.css';
import './styles/panel-content.css';
import './styles/panels.css';
import './styles/overlays.css';

async function startRenderer() {
  const root = createRoot(document.getElementById('root')!);
  if (window.performanceMetrics) {
    const { PerformanceMetrics } = await import('./metrics/PerformanceMetrics');
    root.render(<PerformanceMetrics api={window.performanceMetrics} />);
    return;
  }
  await initializeRendererSettings();
  window.addEventListener('keydown', handleWorkspaceTab);
  root.render(<App />);
}

void startRenderer();
