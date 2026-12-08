import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { SHELF_MODAL_PARAM, SHELL_MODAL_FRAME_PREFIX, SHELL_PORTAL, type ShellPortalKind } from '@shared/shelf-modal';
import { handleWorkspaceTab, WORKTREE_MODAL_KEY_EVENT } from '../utils/workspace-tab';
import { ShelfModalSurface } from './ShelfModalSurface';

type Surface = { root: HTMLElement; ready: () => void };

export function ShellModalSurface({ kind, originProjectId, ...surface }: ComponentProps<typeof ShelfModalSurface> & {
  kind: ShellPortalKind;
  originProjectId?: string;
}) {
  const [target, setTarget] = useState<Surface | 'local'>();
  const dismiss = useRef(surface.dismiss);
  dismiss.current = surface.dismiss;

  useEffect(() => {
    let active = true;
    let popup: Window | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let disconnect: (() => void) | undefined;
    const api = window.shelfApi.shelfModal;
    const releasePopup = () => {
      disconnect?.();
      disconnect = undefined;
      if (popup && !popup.closed) popup.close();
      popup = null;
    };
    const isGlobalRequest = kind === SHELL_PORTAL.globalRequest;
    const open = async () => {
      const reservation = await api.reserveShell(kind, originProjectId);
      if (!active) return;
      if (reservation === 'local') {
        setTarget('local');
        return;
      }
      if (typeof reservation === 'string' && isGlobalRequest) {
        retry = setTimeout(start, reservation === 'busy' ? 150 : 1_000);
        return;
      }
      if (typeof reservation === 'string') throw new Error('The dialog owner is unavailable.');
      const { token } = reservation;
      popup = window.open('about:blank', SHELL_MODAL_FRAME_PREFIX + token);
      if (!popup || popup.closed) throw new Error('The Shelf dialog could not open.');
      const child = popup;
      const doc = child.document;
      child.history.replaceState(null, '', '#' + new URLSearchParams({ [SHELF_MODAL_PARAM]: kind }));
      doc.documentElement.classList.add('shelf-modal-window');
      doc.title = surface.label ?? 'Shelf';
      const root = doc.createElement('div');
      root.id = 'root';
      doc.body.append(root);

      const updateRootStyle = () => {
        doc.documentElement.setAttribute('style', document.documentElement.getAttribute('style') ?? '');
      };
      const observer = new MutationObserver(updateRootStyle);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
      updateRootStyle();
      const onClose = () => {
        if (!active) return;
        if (isGlobalRequest) reopen();
        else dismiss.current();
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Tab') handleWorkspaceTab(event, doc);
        else if (kind === SHELL_PORTAL.worktree && !event.defaultPrevented) window.dispatchEvent(new CustomEvent(WORKTREE_MODAL_KEY_EVENT, { detail: event }));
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
          link.addEventListener('error', () => reject(new Error('Could not load Shelf dialog styles.')), { once: true });
          doc.head.append(link);
        });
      }));
      if (active && popup === child && !child.closed) setTarget({ root, ready: () => api.readyShell(token) });
    };
    const reopen = () => {
      releasePopup();
      setTarget(undefined);
      retry = setTimeout(start, 1_000);
    };
    const start = () => {
      void open().catch(error => {
        if (!active) return;
        if (isGlobalRequest) {
          reopen();
          return;
        }
        dismiss.current();
        void window.shelfApi.dialog.warn('Could not open Shelf dialog', String(error));
      });
    };
    start();
    return () => {
      active = false;
      clearTimeout(retry);
      releasePopup();
    };
  }, [kind, originProjectId, surface.label]);

  if (!target) return null;
  if (target === 'local') return <ShelfModalSurface {...surface} workspaceShortcuts={kind === SHELL_PORTAL.worktree} />;
  return createPortal(<ShelfModalSurface {...surface} ready={target.ready} />, target.root);
}
