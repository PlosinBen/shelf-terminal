import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { SHELF_MODAL_PARAM, WORKTREE_MODAL_FRAME_PREFIX, WORKTREE_MODAL_KIND } from '@shared/shelf-modal';
import { handleWorkspaceTab, WORKTREE_MODAL_KEY_EVENT } from '../utils/workspace-tab';
import { ShelfModalSurface } from './ShelfModalSurface';

type Surface = { root: HTMLElement; ready: () => void };

export function WorktreeModalSurface({ originProjectId, ...surface }: ComponentProps<typeof ShelfModalSurface> & {
  originProjectId?: string;
}) {
  const [target, setTarget] = useState<Surface | 'local'>();
  const dismiss = useRef(surface.dismiss);
  dismiss.current = surface.dismiss;

  useEffect(() => {
    let active = true;
    let popup: Window | null = null;
    let disconnect: (() => void) | undefined;
    const api = window.shelfApi.shelfModal;
    void (async () => {
      const reservation = await api.reserveWorktree(originProjectId);
      if (!active) return;
      if (reservation === 'local') {
        setTarget('local');
        return;
      }
      if (reservation === 'busy') throw new Error('The Worktree dialog owner is unavailable.');
      const { token } = reservation;
      popup = window.open('about:blank', WORKTREE_MODAL_FRAME_PREFIX + token);
      if (!popup || popup.closed) throw new Error('The Worktree dialog could not open.');
      const child = popup;
      const doc = child.document;
      child.history.replaceState(null, '', '#' + new URLSearchParams({ [SHELF_MODAL_PARAM]: WORKTREE_MODAL_KIND }));
      doc.documentElement.classList.add('shelf-modal-window');
      doc.title = surface.label ?? 'Worktree';
      const root = doc.createElement('div');
      root.id = 'root';
      doc.body.append(root);

      const updateRootStyle = () => {
        doc.documentElement.setAttribute('style', document.documentElement.getAttribute('style') ?? '');
      };
      const observer = new MutationObserver(updateRootStyle);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
      updateRootStyle();
      const onClose = () => { if (active) dismiss.current(); };
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Tab') handleWorkspaceTab(event, doc);
        else if (!event.defaultPrevented) window.dispatchEvent(new CustomEvent(WORKTREE_MODAL_KEY_EVENT, { detail: event }));
      };
      child.addEventListener('pagehide', onClose);
      child.addEventListener('keydown', onKey);
      disconnect = () => {
        observer.disconnect();
        child.removeEventListener('pagehide', onClose);
        child.removeEventListener('keydown', onKey);
      };

      await Promise.all(Array.from(document.head.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel="stylesheet"]'), source => {
        if (source instanceof HTMLStyleElement) {
          doc.head.append(doc.importNode(source, true));
          return Promise.resolve();
        }
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = source.href;
        return new Promise<void>((resolve, reject) => {
          link.addEventListener('load', () => resolve(), { once: true });
          link.addEventListener('error', () => reject(new Error('Could not load Worktree dialog styles.')), { once: true });
          doc.head.append(link);
        });
      }));
      if (active && !child.closed) setTarget({ root, ready: () => api.readyWorktree(token) });
    })().catch(error => {
      if (!active) return;
      dismiss.current();
      void window.shelfApi.dialog.warn('Could not open Worktree dialog', String(error));
    });
    return () => {
      active = false;
      disconnect?.();
      if (popup && !popup.closed) popup.close();
    };
  }, [originProjectId, surface.label]);

  if (!target) return null;
  if (target === 'local') return <ShelfModalSurface {...surface} workspaceShortcuts />;
  return createPortal(<ShelfModalSurface {...surface} ready={target.ready} />, target.root);
}
