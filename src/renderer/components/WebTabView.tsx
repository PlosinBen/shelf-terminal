import { useEffect, useRef, useState } from 'react';
import { WEB_SESSION_PARTITION } from '@shared/web-session';
import { isOrdinaryReloadDomKey, WEB_ADDRESS_CLASS } from '@shared/reload-shortcut';
import { DOCUMENT_SOURCE, type DocumentSource, type DocumentTab } from '@shared/link-open-intent';
import type { Connection } from '@shared/types';
import { setWebTabTitle, setWebTabUrl } from '../store';
import { classifyWebTabAddress } from '../web-tab-address';

// Web tab: a hardened <webview> that doubles as the login surface for the shared
// web session. The user logs into Kibana / ArgoCD here; cookies land in the
// `persist:web` partition (owned by main) and the agent's web.fetch rides them.
//
// Hardening: scoped partition, no nodeintegration (default off for <webview>),
// popups disabled. Web content runs isolated in its own process.

interface WebviewEl extends HTMLElement {
  src: string;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
}

interface Props {
  projectId: string;
  tabId: string;
  initialUrl?: string;
  documentPartition?: string;
  connectionType: Connection['type'];
  documentSource?: DocumentSource;
  visible: boolean;
  onOpenDocument(tab: DocumentTab, replaceBlank: boolean): void;
}

const remoteLabels = { ssh: 'SSH', docker: 'Docker', wsl: 'WSL' };

export function WebTabView({ projectId, tabId, initialUrl, documentPartition, connectionType, documentSource, visible, onOpenDocument }: Props) {
  const webviewRef = useRef<WebviewEl | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const submission = useRef(0);
  const usedForWeb = useRef(!!initialUrl && initialUrl !== 'about:blank');
  const [address, setAddress] = useState(initialUrl ?? '');
  const [docTarget, setDocTarget] = useState<DocumentSource>(DOCUMENT_SOURCE.remote);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attached, setAttached] = useState(false);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState({ back: false, forward: false });
  // Freeze the webview `src` at mount. After mount the webview owns its own
  // navigation — server redirects and go()'s explicit loadURL(); `tab.url` in
  // the store (written by did-navigate below) is display/persist ONLY.
  //
  // Binding `src` to the live `tab.url` (via the initialUrl prop) created a
  // feedback loop: every did-navigate wrote tab.url → App re-rendered with a new
  // initialUrl → React rewrote the `src` attribute → the webview re-issued a
  // FRESH top-level GET, aborting the in-flight redirect (ERR_ABORTED loop) and
  // dropping SAML POST-binding params (Azure AADSTS750054). See web-tab#9.
  const initialSrc = useRef(initialUrl || 'about:blank').current;

  useEffect(() => {
    const el = webviewRef.current;
    if (!el) return;

    const updateHistory = () => {
      setHistory({ back: el.canGoBack(), forward: el.canGoForward() });
    };
    const onAttach = () => setAttached(true);
    const onNavigate = (e: Event & { url?: string; isMainFrame?: boolean }) => {
      if (e.isMainFrame === false) return;
      updateHistory();
      // The blank starter page is an implementation detail. Its did-navigate
      // event can arrive after the user has started typing, so never let it
      // clear a fresh tab's address bar.
      if (!e.url || e.url === 'about:blank') return;
      usedForWeb.current = true;
      setAddress(e.url);
      setWebTabUrl(tabId, e.url, { inPage: e.type === 'did-navigate-in-page' });
    };
    const onTitleUpdated = (e: Event & { title?: string }) => {
      if (e.title) setWebTabTitle(tabId, e.title);
    };
    const onStartLoading = () => {
      setLoading(true);
      setLoadError(null);
    };
    const onStopLoading = () => {
      setLoading(false);
      updateHistory();
    };
    // did-fail-load fires for every blocked subframe too; only surface a
    // main-frame failure, and ignore user/programmatic aborts (errorCode -3).
    const onFailLoad = (e: {
      isMainFrame?: boolean;
      errorCode?: number;
      errorDescription?: string;
      validatedURL?: string;
    }) => {
      if (e.isMainFrame === false) return;
      if (e.errorCode === -3) return;
      const desc = e.errorDescription || 'Failed to load';
      setLoadError(e.validatedURL ? `${desc} — ${e.validatedURL}` : desc);
    };

    el.addEventListener('did-attach', onAttach);
    el.addEventListener('did-navigate', onNavigate);
    el.addEventListener('did-navigate-in-page', onNavigate);
    if (!documentPartition) el.addEventListener('page-title-updated', onTitleUpdated);
    el.addEventListener('did-start-loading', onStartLoading as EventListener);
    el.addEventListener('did-stop-loading', onStopLoading);
    el.addEventListener('did-fail-load', onFailLoad as EventListener);
    return () => {
      el.removeEventListener('did-attach', onAttach);
      el.removeEventListener('did-navigate', onNavigate);
      el.removeEventListener('did-navigate-in-page', onNavigate);
      if (!documentPartition) el.removeEventListener('page-title-updated', onTitleUpdated);
      el.removeEventListener('did-start-loading', onStartLoading as EventListener);
      el.removeEventListener('did-stop-loading', onStopLoading);
      el.removeEventListener('did-fail-load', onFailLoad as EventListener);
    };
  }, [tabId, documentPartition]);

  // Auto-focus the address bar when a fresh web tab opens (no initial URL),
  // mirroring a browser's new-tab behavior.
  useEffect(() => {
    if (visible && !initialUrl) addressRef.current?.focus();
    // Only on mount — re-focusing on every visibility toggle would steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const target = classifyWebTabAddress(address);
  const remoteLabel = connectionType === 'local' ? undefined : remoteLabels[connectionType];
  const previewIsRemote = !!remoteLabel && documentSource === DOCUMENT_SOURCE.remote;
  const targetIsRemote = docTarget === DOCUMENT_SOURCE.remote;
  const targetLabel = targetIsRemote ? remoteLabel : 'Local';
  const toggleLabel = `Document source: ${targetLabel}. Switch to ${targetIsRemote ? 'Local' : remoteLabel}`;

  const go = async () => {
    if (documentPartition) return;
    if (!target || (target.kind === 'web' && !attached)) return;
    const request = ++submission.current;
    setLoadError(null);
    if (target.kind === 'document') {
      try {
        const result = await window.shelfApi.openLocalDocument({
          url: target.url,
          pathFormat: 'literal',
          documentSource: remoteLabel ? docTarget : undefined,
          reason: 'Open a document from the Web address bar',
          source: { kind: 'project-tab', projectId, tabId },
        });
        const webview = webviewRef.current;
        if (request !== submission.current || !webview) return;
        if (result.kind !== 'document') {
          throw new Error(result.kind === 'message' ? result.title : 'Could not open document');
        }
        const replaceBlank = !usedForWeb.current;
        onOpenDocument(result.tab, replaceBlank);
        if (!replaceBlank) {
          setAddress(webview.getURL());
          addressRef.current?.blur();
        }
      } catch (error) {
        if (request === submission.current && webviewRef.current) {
          setLoadError(error instanceof Error ? error.message : 'Could not open document');
        }
      }
      return;
    }
    usedForWeb.current = true;
    addressRef.current?.blur(); // leave the address bar like a browser does on Enter
    webviewRef.current?.loadURL(target.url).catch(() => { /* invalid URL — webview emits did-fail-load */ });
  };

  const loadAction = loading ? 'Stop loading' : 'Reload';
  const reload = () => {
    if (attached) webviewRef.current?.reload();
  };

  return (
    <div className="web-tab" style={{ display: visible ? 'flex' : 'none', flexDirection: 'column', position: 'absolute', inset: 0 }}>
      <div className="web-tab-toolbar">
        <button type="button" className="web-tab-nav" title="Back" aria-label="Back" disabled={!history.back} onClick={() => webviewRef.current?.goBack()}>‹</button>
        <button type="button" className="web-tab-nav" title="Forward" aria-label="Forward" disabled={!history.forward} onClick={() => webviewRef.current?.goForward()}>›</button>
        <button
          type="button"
          className="web-tab-nav"
          title={loadAction}
          aria-label={loadAction}
          disabled={!attached}
          onClick={() => {
            if (loading) webviewRef.current?.stop();
            else reload();
          }}
        >{loading ? '×' : '⟳'}</button>
        <input
          ref={addressRef}
          className={WEB_ADDRESS_CLASS + " field-compact"}
          value={address}
          placeholder="Enter a URL or .md/.html path"
          spellCheck={false}
          readOnly={!!documentPartition}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (isOrdinaryReloadDomKey(e.nativeEvent, navigator.platform.includes('Mac'))) {
              e.preventDefault();
              e.stopPropagation();
              if (!e.repeat) reload();
            } else if (e.key === 'Enter') void go();
          }}
        />
        {documentPartition ? (
          <span className="web-tab-identity" title={previewIsRemote ? 'This document is stored on the remote project' : 'This document is stored on your machine'}>
            {previewIsRemote ? remoteLabel : 'Local'}
          </span>
        ) : remoteLabel && target?.kind === 'document' ? (
          <button
            type="button"
            className="web-tab-identity web-tab-source-toggle"
            title={toggleLabel}
            aria-label={toggleLabel}
            onMouseDown={event => {
              if (document.activeElement === addressRef.current) event.preventDefault();
            }}
            onClick={() => setDocTarget(current => current === DOCUMENT_SOURCE.remote ? DOCUMENT_SOURCE.local : DOCUMENT_SOURCE.remote)}
          >
            {targetLabel}
          </button>
        ) : (
          <span className="web-tab-identity" title={target?.kind === 'document' ? 'This document will open from your machine' : 'This page uses your local network and browser sign-in'}>
            Local
          </span>
        )}
      </div>
      {loadError && (
        <div className="web-tab-error">
          <div className="web-tab-error-message" role="alert">{loadError}</div>
          <button
            type="button"
            className="web-tab-nav"
            title="Dismiss error"
            aria-label="Dismiss error"
            onClick={() => {
              setLoadError(null);
              addressRef.current?.focus();
            }}
          >×</button>
        </div>
      )}
      <webview
        ref={webviewRef as React.Ref<HTMLElement>}
        src={initialSrc}
        partition={documentPartition ?? WEB_SESSION_PARTITION}
        style={{ flex: 1, border: 'none' }}
      />
    </div>
  );
}
