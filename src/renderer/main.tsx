import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StopDelegationDialog } from './components/agent/StopDelegationDialog';
import { STOP_DELEGATION_DIALOG_PARAM } from '@shared/stop-delegation-dialog';
import { initializeRendererSettings } from './renderer-settings';
import { handleWorkspaceTab } from './utils/workspace-tab';
import { SHELF_MODAL, SHELF_MODAL_PARAM } from '@shared/shelf-modal';
import { ShelfModalSurface } from './components/ShelfModalSurface';
import { FOLDER_PICKER_HEADING_ID, PickerDialog } from './components/FolderPicker';
import { QUICK_NOTE_HEADING_ID, QuickNoteDialog } from './components/QuickNoteOverlay';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/settings.css';
import './styles/workspace-controls.css';
import './styles/agent.css';
import './styles/panels.css';
import './styles/overlays.css';

async function startRenderer() {
  const query = new URLSearchParams(location.search);
  const worker = query.get(STOP_DELEGATION_DIALOG_PARAM);
  const modal = query.has(SHELF_MODAL_PARAM);
  if (worker) document.documentElement.classList.add('stop-delegation-window');
  if (modal) document.documentElement.classList.add('shelf-modal-window');
  await initializeRendererSettings();
  const root = createRoot(document.getElementById('root')!);
  if (modal) {
    const api = window.shelfApi.shelfModal;
    const content = await api.content();
    const dismiss = () => api.close();
    window.addEventListener('keydown', handleWorkspaceTab);
    if (content.kind === SHELF_MODAL.newProject) {
      root.render(<ShelfModalSurface labelledBy={FOLDER_PICKER_HEADING_ID} initialFocus=".fp-browser-filter" dismiss={dismiss} ready={api.ready}>
        <PickerDialog projects={content.projects} onCancel={dismiss} onSelect={api.close} />
      </ShelfModalSurface>);
    } else if (content.noteProject) {
      root.render(<ShelfModalSurface labelledBy={QUICK_NOTE_HEADING_ID} initialFocus=".quick-note-textarea" dismiss={dismiss} ready={api.ready}>
        <QuickNoteDialog project={content.noteProject} close={dismiss} />
      </ShelfModalSurface>);
    }
  } else if (worker) {
    root.render(<StopDelegationDialog worker={worker} />);
  } else {
    window.addEventListener('keydown', handleWorkspaceTab);
    root.render(<App />);
  }
}

void startRenderer();
