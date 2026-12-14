import React, { useState } from 'react';
import {
  beginLogin,
  finishLogin,
  peekAgentTab,
  setAuthBusy,
  setAuthError,
  setAuthRequired,
  useAgentTab,
} from '../../agentTabStore';
import { emitAgent } from '../../events';
import { debugLog } from '../../debugLog';
import { LINK_OPEN } from '@shared/link-open-intent';
import { validAntigravityLoginCode } from '@shared/antigravity-login-code';

interface Props {
  tabId: string;
  connectionBlocked: boolean;
}

function ManualLoginForm({ tabId, url, attemptId, disabled }: {
  tabId: string; url: string; attemptId: string; disabled: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setAuthError(tabId, 'Could not copy the sign-in URL. Try Copy URL again.');
    }
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get('code') ?? '').trim();
    if (!validAntigravityLoginCode(code)) {
      setAuthError(tabId, 'Enter the authorization code from Google.');
      return;
    }
    form.reset();
    setAuthError(tabId, null);
    setSubmitting(true);
    try {
      if (!await window.shelfApi.agent.submitLoginCode(tabId, attemptId, code)) throw new Error();
    } catch {
      setSubmitting(false);
      setAuthError(tabId, 'Could not submit the authorization code. Try again.');
    }
  };
  return (
    <>
      <div className="agent-auth-instructions">Paste the sign-in URL into your chosen browser profile and sign in with Google.</div>
      <button className="agent-reset-btn" type="button" onClick={copy} disabled={disabled}>Copy URL</button>
      {copied && <span role="status">URL copied</span>}
      <form className="agent-auth-manual-form" onSubmit={submit}>
        <label>
          Authorization code
          <input name="code" type="password" autoComplete="off" spellCheck={false} required maxLength={2048}
            disabled={disabled || submitting} />
        </label>
        <button className="agent-reset-btn" type="submit" disabled={disabled || submitting}>
          {submitting ? 'Verifying…' : 'Submit code'}
        </button>
      </form>
    </>
  );
}

/**
 * Full-pane replacement for the chat UI when the provider reports
 * authentication is missing. Shows method-specific instructions
 * (api-key / oauth / sdk-managed) and a verification button that calls
 * checkAuth (kept as direct IPC — checkAuth returns Promise<boolean>
 * which the event-bus pattern can't carry).
 *
 * Caller (AgentView) renders this *instead of* the chat area when
 * tab.authRequired is set; on verification success the store clears
 * authRequired and the normal chat UI renders again.
 */
export function AuthPane({ tabId, connectionBlocked }: Props) {
  const tab = useAgentTab(tabId);
  const authRequired = tab?.authRequired ?? null;
  const authBusy = tab?.authBusy ?? false;
  const authError = tab?.authError ?? null;
  const authMethod = tab?.capabilities?.authMethod;
  const loginPrompt = tab?.loginPrompt ?? null;
  const loginBusy = tab?.loginBusy ?? false;
  const [loginActionPending, setLoginActionPending] = useState(false);

  if (!authRequired) return null;

  const providerName = authRequired.provider;

  // The provider owns the OAuth lifecycle. auth_login_done settles it after
  // the device approval or manual code verification completes.
  const startLogin = async () => {
    beginLogin(tabId);
    setLoginActionPending(true);
    try {
      if (!await window.shelfApi.agent.startLogin(tabId)) {
        throw new Error('Could not start login for this agent.');
      }
    } catch (err) {
      debugLog('agent-auth', `tabId=${tabId} startLogin IPC failed`);
      if (peekAgentTab(tabId)?.loginBusy) {
        const reason = err instanceof Error ? err.message : String(err);
        finishLogin(tabId, { provider: providerName, ok: false, error: reason || 'Could not start login.' });
      }
    } finally {
      setLoginActionPending(false);
    }
  };
  const cancelLogin = async () => {
    setAuthError(tabId, null);
    setLoginActionPending(true);
    try {
      await window.shelfApi.agent.cancelLogin(tabId);
    } catch (err) {
      debugLog('agent-auth', `tabId=${tabId} cancelLogin IPC rejected`);
      if (peekAgentTab(tabId)?.loginBusy) {
        const reason = err instanceof Error ? err.message : String(err);
        setAuthError(tabId, reason || 'Could not cancel login.');
      }
    } finally {
      setLoginActionPending(false);
    }
  };
  const startSdkLogin = () => {
    const command = authMethod?.kind === 'sdk-managed' && typeof authMethod.loginCommand === 'string'
      ? authMethod.loginCommand.trim()
      : '';
    if (!command) {
      setAuthError(tabId, 'No login command is available for this provider.');
      return;
    }
    setAuthError(tabId, null);
    emitAgent('agent:openAuthTerminal', { tabId, provider: providerName, command });
  };

  const retry = async () => {
    setAuthBusy(tabId, true);
    setAuthError(tabId, null);
    // checkAuth is a query (returns Promise<boolean>), not a notify —
    // direct IPC keeps the return value. Going through emit would
    // need an inbound 'agent:onAuthChecked' event, not worth the
    // plumbing for a one-shot UI affordance.
    try {
      const result = await window.shelfApi.agent.checkAuth(tabId);
      if (result) {
        setAuthRequired(tabId, null);
        setAuthError(tabId, null);
      } else {
        setAuthError(tabId, 'Still no valid credentials found.');
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setAuthError(tabId, reason || 'Could not check authentication.');
      debugLog('agent-auth', `tabId=${tabId} checkAuth IPC rejected`);
    } finally {
      setAuthBusy(tabId, false);
    }
  };

  return (
    <div className={loginPrompt?.manualAttemptId ? 'agent-auth-pane agent-auth-pane-manual' : 'agent-auth-pane'}>
      <div className="agent-auth-title">
        {authMethod?.kind === 'api-key' ? `${providerName} API key missing` :
         authMethod?.kind === 'sdk-managed' ? `${providerName} SDK not signed in` :
         `${providerName} not authenticated`}
      </div>
      {authMethod?.kind === 'api-key' && (
        <div className="agent-auth-instructions">
          {providerName} needs an API key.
          {authMethod.setupUrl && (
            <>
              {' '}Get one at <a
                className="agent-auth-link"
                {...{ [LINK_OPEN.destinationAttribute]: LINK_OPEN.external }}
                href={authMethod.setupUrl}
                target="_blank"
                rel="noreferrer"
              >{authMethod.setupUrl}</a>.
            </>
          )}
        </div>
      )}
      {authMethod?.kind === 'oauth' && (
        <>
          {loginBusy ? (
            <div className="agent-auth-login-progress">
              {loginPrompt?.manualAttemptId ? (
                <ManualLoginForm key={loginPrompt.manualAttemptId} tabId={tabId} url={loginPrompt.prefilledUri}
                  attemptId={loginPrompt.manualAttemptId} disabled={connectionBlocked || loginActionPending} />
              ) : loginPrompt ? (
                <>
                  <div className="agent-auth-instructions">
                    Choose Copy URL or Open with default app in the link prompt. You can also open this link again:
                  </div>
                  <a className="agent-auth-link" {...{ [LINK_OPEN.destinationAttribute]: LINK_OPEN.external }} href={loginPrompt.prefilledUri} target="_blank" rel="noreferrer">
                    {loginPrompt.prefilledUri}
                  </a>
                  <div className="agent-auth-instructions">
                    or visit <code>{loginPrompt.verificationUri}</code> and enter this code:
                  </div>
                  <div className="agent-auth-code">{loginPrompt.userCode}</div>
                </>
              ) : (
                <div className="agent-auth-instructions">Starting login…</div>
              )}
              <div className="agent-auth-waiting">Waiting for authorization…</div>
              <button className="agent-reset-btn" disabled={connectionBlocked || loginActionPending} onClick={cancelLogin}>Cancel</button>
            </div>
          ) : (
            <>
              <div className="agent-auth-instructions">Sign in to {providerName}:</div>
              <button className="agent-reset-btn" disabled={connectionBlocked || loginActionPending || authBusy} onClick={startLogin}>Log in</button>
              {authMethod.instructions && authMethod.instructions.length > 0 && (
                <ul className="agent-auth-list agent-auth-hints">
                  {authMethod.instructions.map((ins, i) => (
                    <li key={i}>{ins.command && <code>{ins.command}</code>}{ins.label && ` — ${ins.label}`}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
      {authMethod?.kind === 'sdk-managed' && (
        <>
          <div className="agent-auth-instructions">
            Open a terminal on this connection to sign in, then return and check again.
          </div>
          <button className="agent-reset-btn" onClick={startSdkLogin}>Log in</button>
          <ul className="agent-auth-list">
            {authMethod.instructions.map((ins, i) => (
              <li key={i}>{ins.command && <code>{ins.command}</code>}{ins.label && ` — ${ins.label}`}</li>
            ))}
          </ul>
          <button className="agent-reset-btn" disabled={connectionBlocked || authBusy} onClick={retry}>
            {authBusy ? 'Checking…' : 'Check again'}
          </button>
        </>
      )}
      {!loginBusy && authMethod?.kind !== 'sdk-managed' && (
        <button className="agent-reset-btn" disabled={connectionBlocked || authBusy || loginActionPending} onClick={retry}>
          {authBusy ? 'Checking…' : 'Retry'}
        </button>
      )}
      {authError && <div className="agent-auth-error" role="alert">{authError}</div>}
    </div>
  );
}
