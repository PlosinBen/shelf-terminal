import { useEffect, useState, useCallback, useRef } from 'react';
import { projectDisplayLabel, useStore } from '../../store';
import { WEB_ORIGIN_LABEL_MAX_LENGTH, type WebSessionEntry, type WebGrantsByProject, type WebDownloadGrantsByProject, type WebDownloadGrant, type WebOriginLabels } from '@shared/web-session';

function SiteIdentity({ origin, label }: { origin: string; label?: string }) {
  return (
    <span className="web-list-stack">
      <span className="web-list-main">{label ?? origin}</span>
      {label && <span className="web-list-origin">{origin}</span>}
    </span>
  );
}

export function WebSettingsTab() {
  const { projects } = useStore();
  const [sessions, setSessions] = useState<WebSessionEntry[] | null>(null);
  const [downloads, setDownloads] = useState<WebDownloadGrantsByProject | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [grants, setGrants] = useState<WebGrantsByProject | null>(null);
  const [labels, setLabels] = useState<WebOriginLabels | null>(null);
  const [edit, setEdit] = useState<{ origin: string; label: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [labelError, setLabelError] = useState('');
  const restoreRenameFocus = useRef<string | null>(null);
  const focusInput = useCallback((input: HTMLInputElement | null) => input?.focus(), []);

  const refresh = useCallback(() => {
    window.shelfApi.web.listSessions().then(setSessions).catch(() => setSessions([]));
    window.shelfApi.web.listGrants().then(setGrants).catch(() => setGrants({}));
    window.shelfApi.web.listDownloadGrants().then(setDownloads).catch(() => {
      setDownloads({});
      setDownloadError('Could not load download grants. Reopen Settings to retry.');
    });
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    let current = true;
    window.shelfApi.web.listOriginLabels().then(result => {
      if (current) setLabels(result);
    }).catch(() => {
      if (current) setLabelError('Could not load site names. Reopen Settings to retry.');
    });
    return () => { current = false; };
  }, []);

  const nameFor = (projectId: string) => {
    const project = projects.find(p => p.id === projectId);
    return project ? projectDisplayLabel(project) : projectId;
  };

  const onDeleteSession = async (domain: string) => {
    const confirmed = await window.shelfApi.dialog.confirm(
      'Delete Web session',
      `Delete cookies for "${domain}"? This takes effect immediately and logs you out across all projects.`,
      'Delete',
    );
    if (!confirmed) return;
    await window.shelfApi.web.deleteSession(domain);
    refresh();
  };
  const onRevoke = async (projectId: string, origin: string) => {
    await window.shelfApi.web.revokeGrant(projectId, origin);
    refresh();
  };

  const onRevokeDownload = async (projectId: string, entry: WebDownloadGrant) => {
    setDownloadError('');
    try {
      await window.shelfApi.web.revokeDownloadGrant(projectId, entry.origin, entry.destinationKey);
      refresh();
    } catch {
      setDownloadError('Could not revoke download access. Try again.');
    }
  };

  const grantProjects = [...new Set([...Object.keys(grants ?? {}), ...Object.keys(downloads ?? {})])];
  const siteOrigins = [...new Set([
    ...Object.values(grants ?? {}).flat(),
    ...Object.keys(labels ?? {}),
  ])].sort();

  const closeEditor = () => {
    restoreRenameFocus.current = edit?.origin ?? null;
    setLabelError('');
    setEdit(null);
  };

  const saveLabel = async () => {
    if (!edit || saving) return;
    setSaving(true);
    setLabelError('');
    try {
      setLabels(await window.shelfApi.web.setOriginLabel(edit.origin, edit.label));
      closeEditor();
    } catch {
      setLabelError('Could not save site name. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="web-settings">
      <p className="settings-hint">Deleting sessions and revoking access take effect immediately.</p>
      <h3 className="settings-section-title">Logged-in sessions</h3>
      <p className="settings-hint">
        Sites you've logged into in Web tabs (one shared session across all projects). Deleting logs you out.
      </p>
      {sessions === null ? (
        <p className="settings-hint">Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="settings-hint">No logged-in sessions.</p>
      ) : (
        <ul className="web-list">
          {sessions.map((s) => (
            <li key={s.domain} className="web-list-item">
              <span className="web-list-main">{s.domain}</span>
              <span className="web-list-sub">{s.cookieCount} cookie{s.cookieCount === 1 ? '' : 's'}</span>
              <button className="web-list-action" onClick={() => onDeleteSession(s.domain)}>Delete</button>
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="site-names-heading">
        <h3 className="settings-section-title" id="site-names-heading">Site names</h3>
        <p className="settings-hint">Optional display names for granted sites. Applies across all projects in the + Web menu.</p>
        {labelError && <p className="web-label-error" role="alert">{labelError}</p>}
        {labels && grants && (siteOrigins.length === 0 ? (
          <p className="settings-hint">No granted sites yet.</p>
        ) : (
          <ul className="web-list">
            {siteOrigins.map(origin => (
              <li key={origin} className="web-list-item">
                {edit?.origin === origin ? (
                  <form className="web-label-editor" onSubmit={event => {
                    event.preventDefault();
                    void saveLabel();
                  }} onKeyDown={event => {
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !saving) closeEditor();
                  }}>
                    <div className="web-list-stack">
                      <input className="field-compact"
                        aria-label={`Display name for ${origin}`}
                        placeholder="Display name (empty to clear)"
                        value={edit.label}
                        maxLength={WEB_ORIGIN_LABEL_MAX_LENGTH}
                        readOnly={saving}
                        ref={focusInput}
                        onChange={event => setEdit({ origin, label: event.target.value })}
                      />
                      <span className="web-list-origin">{origin}</span>
                    </div>
                    <button className="web-list-action" type="submit" disabled={saving}>Save</button>
                    <button className="web-list-action" type="button" onClick={closeEditor} disabled={saving}>Cancel</button>
                  </form>
                ) : (
                  <>
                    <SiteIdentity origin={origin} label={labels[origin]} />
                    <button className="web-list-action" ref={button => {
                      if (button && origin === restoreRenameFocus.current) {
                        button.focus();
                        restoreRenameFocus.current = null;
                      }
                    }} disabled={saving} onClick={() => {
                      setLabelError('');
                      setEdit({ origin, label: labels[origin] ?? '' });
                    }}>Rename</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ))}
        {(!labels || !grants) && !labelError && <p className="settings-hint">Loading…</p>}
      </section>

      <h3 className="settings-section-title">Agent web access</h3>
      <p className="settings-hint">
        Origins each project's agent may call with your logged-in session. Granted via the permission prompt; revoke any here.
      </p>
      {downloadError && <p className="settings-hint" role="alert">{downloadError}</p>}
      {grants === null || downloads === null ? (
        <p className="settings-hint">Loading…</p>
      ) : grantProjects.length === 0 ? (
        <p className="settings-hint">No grants yet.</p>
      ) : (
        <div className="web-grants">
          {grantProjects.map(projectId => (
            <div key={projectId} className="web-grants-group">
              <div className="web-grants-project">{nameFor(projectId)}</div>
              <ul className="web-list">
                {(grants[projectId] ?? []).map(origin => (
                  <li key={origin} className="web-list-item">
                    <SiteIdentity origin={origin} label={labels?.[origin]} />
                    <button className="web-list-action" onClick={() => onRevoke(projectId, origin)}>Revoke</button>
                  </li>
                ))}
                {(downloads[projectId] ?? []).map(entry => (
                  <li key={JSON.stringify([entry.origin, entry.destinationKey])} className="web-list-item">
                    <span className="web-list-stack">
                      <span className="web-list-main">{labels?.[entry.origin] ?? entry.origin}</span>
                      {labels?.[entry.origin] && <span className="web-list-origin">{entry.origin}</span>}
                      <span className="web-list-origin">Download · {entry.destination}</span>
                    </span>
                    <button className="web-list-action" onClick={() => onRevokeDownload(projectId, entry)}>Revoke download</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
