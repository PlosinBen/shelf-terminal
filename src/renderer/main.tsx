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
  // Cancel the browser's mouse focus transfer while keeping click activation.
  // Components can still move focus explicitly when opening or switching views.
  window.addEventListener('mousedown', event => {
    if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    if (!button || button.matches(':disabled, [data-mouse-focus]')) return;
    if (event.target.closest('[draggable]')?.matches('[draggable="true"]')) return;
    event.preventDefault();
  });
  root.render(<App />);
}

void startRenderer();
