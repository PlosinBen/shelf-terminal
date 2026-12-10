import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DelegationTargetDialog } from './components/agent/DelegationPanel';
import { StopDelegationDialog } from './components/agent/StopDelegationDialog';
import { initializeRendererSettings } from './renderer-settings';
import { handleWorkspaceTab } from './utils/workspace-tab';
import { SHELF_MODAL, SHELF_MODAL_PARAM } from '@shared/shelf-modal';
import { ShelfModalSurface } from './components/ShelfModalSurface';
import { FOLDER_PICKER_HEADING_ID, PickerDialog } from './components/FolderPicker';
import { QUICK_NOTE_HEADING_ID, QuickNoteDialog } from './components/QuickNoteOverlay';
import { SettingsSession } from './components/SettingsPanel';
import { ProjectEditor } from './components/ProjectEditPanel';
import { RemoveProjectDialog } from './components/RemoveConfirmDialog';
import { LinkPreview } from './components/LinkPreview';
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
  const query = new URLSearchParams(location.search);
  const modal = query.has(SHELF_MODAL_PARAM);
  if (modal) document.documentElement.classList.add('shelf-modal-window');
  await initializeRendererSettings();
  const root = createRoot(document.getElementById('root')!);
  if (modal) {
    const api = window.shelfApi.shelfModal;
    const content = await api.content();
    const dismiss = () => api.close();
    if (content.kind !== SHELF_MODAL.stopDelegation) window.addEventListener('keydown', handleWorkspaceTab);
    if (content.kind === SHELF_MODAL.newProject) {
      root.render(<ShelfModalSurface labelledBy={FOLDER_PICKER_HEADING_ID} initialFocus=".fp-browser-filter" dismiss={dismiss} ready={api.ready}>
        <PickerDialog projects={content.projects} onCancel={dismiss} onSelect={api.close} />
      </ShelfModalSurface>);
    } else if (content.kind === SHELF_MODAL.authorizeWorker && content.authorization) {
      root.render(<DelegationTargetDialog request={content.authorization} ready={api.ready} choose={api.selectWorker} />);
    } else if (content.kind === SHELF_MODAL.stopDelegation && content.worker) {
      root.render(<StopDelegationDialog worker={content.worker} ready={api.ready} />);
    } else if (content.kind === SHELF_MODAL.removeProject && content.removal) {
      root.render(<RemoveProjectDialog confirmation={content.removal} dismiss={dismiss} ready={api.ready}
        confirm={cleanWorktree => api.action({ kind: SHELF_MODAL.removeProject, cleanWorktree })} />);
    } else if (content.kind === SHELF_MODAL.settings) {
      root.render(<SettingsSession close={dismiss} ready={api.ready} />);
    } else if (content.kind === SHELF_MODAL.editProject && content.editProject) {
      root.render(<ProjectEditor project={content.editProject} close={dismiss} ready={api.ready}
        save={edits => api.action({ kind: SHELF_MODAL.editProject, edits })}
        reload={async () => {
          const refreshed = (await api.content()).editProject;
          if (!refreshed) throw new Error('Project is unavailable');
          return refreshed;
        }} />);
    } else if (content.kind === SHELF_MODAL.linkPreview && content.preview) {
      root.render(<LinkPreview result={content.preview.result} close={dismiss} ready={api.ready}
        openDocument={content.preview.documentInput && (async () => {
          const result = await api.action({ kind: SHELF_MODAL.linkPreview });
          if (!result.ok) throw new Error('error' in result ? result.error : 'Could not open local document');
          dismiss();
        })} />);
    } else if (content.noteProject) {
      root.render(<ShelfModalSurface labelledBy={QUICK_NOTE_HEADING_ID} initialFocus=".quick-note-textarea" dismiss={dismiss} ready={api.ready}>
        <QuickNoteDialog project={content.noteProject} close={dismiss} />
      </ShelfModalSurface>);
    }
  } else {
    window.addEventListener('keydown', handleWorkspaceTab);
    root.render(<App />);
  }
}

void startRenderer();
