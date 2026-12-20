import { KeyIcon, CheckIcon, CloseIcon } from '../icons';
import { useEffect, useId, useRef, useState } from 'react';
import { tabFieldScope } from '../../utils/workspace-tab';
import type { SSHConnection, SSHTarget } from '@shared/types';
import { sshTargetKey, sshTargetLabel } from '@shared/ssh-target';
import { establishProjectSsh } from '../../ssh-project-connect';

interface Props {
  previous?: SSHConnection;
  onBrowse: (connection: SSHConnection) => void;
  onDraftChange: (connection: SSHConnection) => void;
  onCancel: () => void;
}

type TestResult = { ok: boolean; message: string };

export function SshConnectionForm({ previous, onBrowse, onDraftChange, onCancel }: Props) {
  const [host, setHost] = useState(previous?.host ?? '');
  const [port, setPort] = useState(previous?.port?.toString() ?? '');
  const [user, setUser] = useState(previous?.user ?? '');
  const [identity, setIdentity] = useState(previous?.identityFile ?? '');
  const [password, setPassword] = useState('');
  const [servers, setServers] = useState<SSHTarget[]>([]);
  const [connected, setConnected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const [showDetails, setShowDetails] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [focus, setFocus] = useState<'browse' | 'password'>();
  const revision = useRef(0);
  const mounted = useRef(false);
  const running = useRef(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const hostInput = useRef<HTMLInputElement>(null);
  const portInput = useRef<HTMLInputElement>(null);

  const target: SSHConnection = {
    type: 'ssh',
    host: host.trim(),
    user: user.trim() || undefined,
    port: port ? Number(port) : undefined,
    identityFile: identity.trim() || undefined,
  };
  const activeKey = sshTargetKey(target);
  const validHost = Boolean(target.host) && !/^[\-]|[\s@/\\]/.test(target.host);
  const validPort = target.port === undefined || (target.port >= 1 && target.port <= 65535);
  const hostError = 'Enter a hostname, IP address, or SSH alias.';
  const portError = 'Enter a port from 1 to 65535.';
  const validationId = useId();
  const hostErrorId = `${validationId}-host`;
  const portErrorId = `${validationId}-port`;
  const invalidHost = attempted && !validHost;
  const invalidPort = attempted && !validPort;
  const ready = result?.ok ?? connected.has(activeKey);

  useEffect(() => {
    onDraftChange({
      type: 'ssh',
      host,
      user: user || undefined,
      port: port ? Number(port) : undefined,
      identityFile: identity || undefined,
    });
  }, [host, user, port, identity, onDraftChange]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void window.shelfApi.ssh.servers().then(async recent => {
      if (!active) return;
      setServers(recent);
      const statuses = await Promise.all(recent.map(async server => ({
        key: sshTargetKey(server),
        online: await window.shelfApi.connector.isConnected({ type: 'ssh', ...server }).catch(() => false),
      })));
      if (active) setConnected(current => new Set([...current, ...statuses.filter(status => status.online).map(status => status.key)]));
    }).catch(() => {});
    return () => { active = false; mounted.current = false; revision.current += 1; };
  }, []);

  useEffect(() => {
    if (!focus) return;
    (focus === 'browse' ? browseButton.current : passwordInput.current)?.focus();
    setFocus(undefined);
  }, [focus]);

  function invalidate() {
    revision.current += 1;
    setResult(undefined);
    setShowDetails(false);
    setCopyStatus('');
  }

  function selectServer(server: SSHTarget) {
    invalidate();
    setAttempted(false);
    setHost(server.host);
    setPort(server.port?.toString() ?? '');
    setUser(server.user ?? '');
    setIdentity(server.identityFile ?? '');
    setPassword('');
    setFocus(connected.has(sshTargetKey(server)) ? 'browse' : 'password');
  }

  async function establish(browse: boolean) {
    if (running.current) return;
    if (!validHost || !validPort) {
      setAttempted(true);
      (validHost ? portInput : hostInput).current?.focus();
      return;
    }
    const attempt = ++revision.current;
    running.current = true;
    setBusy(true);
    setResult(undefined);
    setCopyStatus('');
    setShowDetails(false);
    const outcome = await establishProjectSsh(target, password || undefined,
      () => mounted.current && revision.current === attempt);
    if (!mounted.current) return;
    running.current = false;
    setBusy(false);
    if (revision.current !== attempt || outcome.status === 'cancelled') return;
    const ok = outcome.status === 'connected';
    setConnected(current => {
      const next = new Set(current);
      if (ok) next.add(activeKey);
      else next.delete(activeKey);
      return next;
    });
    if (ok) {
      setPassword('');
      if (browse) {
        onBrowse(target);
        return;
      }
    }
    setResult({ ok, message: outcome.status === 'failed' ? outcome.message : `Connected to ${sshTargetLabel(target)}.` });
    setShowDetails(true);
  }

  return (
    <form className="conn-step" {...tabFieldScope} onSubmit={event => { event.preventDefault(); void establish(true); }}>
      <div className="conn-form-body">
        {servers.length > 0 && <div className="conn-server-list">
          <div className="conn-label">Recent Servers</div>
          <div className="conn-server-items">{servers.map(server => {
            const key = sshTargetKey(server);
            const online = connected.has(key);
            const label = sshTargetLabel(server);
            return <button key={key} type="button" className="conn-server-item" disabled={busy}
              aria-pressed={key === activeKey}
              title={`${label}${server.identityFile ? ` · ${server.identityFile}` : ''} · ${online ? 'Connected' : 'Disconnected'}`}
              onClick={() => selectServer(server)}>
              <span aria-hidden="true" className={`conn-status-dot${online ? ' connected' : ''}`} />
              {label}{server.identityFile && <span role="img" aria-label="Identity file"><KeyIcon /></span>}
            </button>;
          })}</div>
        </div>}
        <div className="conn-ssh-address">
          <label className="conn-field"><span className="conn-label">Host</span>
            <input className="conn-input" name="host" aria-invalid={invalidHost || undefined}
              aria-describedby={invalidHost ? hostErrorId : undefined} ref={hostInput} autoFocus disabled={busy} value={host}
              onChange={event => { invalidate(); setPassword(''); setHost(event.target.value); }} /></label>
          <label className="conn-field"><span className="conn-label">Port (optional)</span>
            <input className="conn-input conn-input-short" name="port" aria-invalid={invalidPort || undefined}
              aria-describedby={invalidPort ? portErrorId : undefined} ref={portInput} disabled={busy} value={port}
              inputMode="numeric" maxLength={5}
              onChange={event => { invalidate(); setPassword(''); setPort(event.target.value.replace(/\D/g, '').slice(0, 5)); }} /></label>
        </div>
        {invalidHost && <div id={hostErrorId} className="field-error" role="alert">{hostError}</div>}
        {invalidPort && <div id={portErrorId} className="field-error" role="alert">{portError}</div>}
        <label className="conn-field"><span className="conn-label">User (optional)</span>
          <input className="conn-input" name="user" disabled={busy} value={user}
            onChange={event => { invalidate(); setPassword(''); setUser(event.target.value); }} /></label>
        <label className="conn-field"><span className="conn-label">Identity file (optional)</span>
          <input className="conn-input" name="identityFile" disabled={busy} value={identity}
            onChange={event => { invalidate(); setPassword(''); setIdentity(event.target.value); }} /></label>
        <label className="conn-field"><span className="conn-label">Password (optional)</span>
          <input className="conn-input" name="password" type="password" autoComplete="off" ref={passwordInput}
            disabled={busy} value={password}
            onChange={event => { invalidate(); setPassword(event.target.value); }} /></label>
      </div>
      <div className="conn-actions conn-ssh-actions">
        <div className="conn-test-controls">
          <button type="button" className="conn-btn" disabled={busy}
            onClick={() => void establish(false)}>Test Connection</button>
          {result && <>
            <button type="button" className="conn-btn conn-btn-cancel conn-test-result" aria-expanded={showDetails}
              onClick={() => setShowDetails(value => !value)}>{result.ok ? <><CheckIcon /> Connected</> : <><CloseIcon /> Failed</>}</button>
            {showDetails && <div className="conn-test-popover" onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setShowDetails(false);
              }
            }}>
              <div role={result.ok ? 'status' : 'alert'}>
                <strong>{result.ok ? 'Succeeded' : 'Connection Failed'}</strong>
                <p>{result.message}</p>
              </div>
              <div className="conn-actions">
                <span role="status">{copyStatus}</span>
                <button type="button" className="conn-btn conn-btn-cancel" onClick={() => {
                  navigator.clipboard.writeText(result.message).then(() => setCopyStatus('Copied'),
                    () => setCopyStatus('Could not copy'));
                }}>Copy</button>
                <button type="button" className="conn-btn conn-btn-cancel"
                  onClick={() => setShowDetails(false)}>Close</button>
              </div>
            </div>}
          </>}
        </div>
        <button type="button" className="conn-btn conn-btn-cancel" onClick={onCancel}>Cancel</button>
        <button type="submit" ref={browseButton} className="conn-btn conn-btn-next" disabled={busy}>
          {busy ? 'Connecting…' : ready ? 'Browse Folders →' : 'Connect & Browse'}
        </button>
      </div>
    </form>
  );
}
