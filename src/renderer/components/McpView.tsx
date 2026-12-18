import { PanelButton, PanelEmptyState, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import { useEffect, useState, useCallback, useId, useLayoutEffect, useRef } from 'react';
import { tabFieldScope } from '../utils/workspace-tab';
import { closeRightSidebar } from '../store';
import type { McpServerBlock, McpStdioBlock, McpHttpBlock } from '@shared/mcp';
import { RightPanel, RightPanelIconButton } from './RightPanel';
import { RightPanelDetail } from './RightPanelDetail';
import { ArrowLeftIcon, HelpIcon } from './icons';

// App-level MCP servers manager (right sidebar — sibling to the Skills panel:
// both are App-layer, Shelf-managed, fed to the agent). Set once → every project,
// both agents, run on whichever machine the agent runs on. Additive on top of the
// agent's native config — see features/app-level-mcps. The CRUD here is unchanged
// from when this lived in Settings → MCP; only the host shell moved.

type Transport = 'stdio' | 'http';
type ValidationField = 'name' | 'command' | 'url' | 'env' | 'headers';
type FormError = { message: string; field?: ValidationField };

interface FormState {
  /** null = adding a new server; otherwise the name being edited (for rename). */
  originalName: string | null;
  name: string;
  type: Transport;
  command: string;
  args: string;    // one per line
  env: string;     // KEY=value per line
  url: string;
  headers: string; // KEY=value per line
}

const EMPTY_FORM: FormState = {
  originalName: null, name: '', type: 'stdio', command: '', args: '', env: '', url: '', headers: '',
};

function parseLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean);
}
function parseKeyVals(text: string, field: 'Env' | 'Headers'): { values: Record<string, string> } | { error: string } {
  const out: Record<string, string> = {};
  for (const [index, line] of text.split('\n').entries()) {
    const t = line.trim();
    if (!t) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) return { error: `${field} line ${index + 1} must use KEY=value with a non-empty key` };
    out[t.slice(0, eq).trim()] = t.slice(eq + 1);
  }
  return { values: out };
}
function stringifyKeyVals(map: Record<string, string> | undefined): string {
  return map ? Object.entries(map).map(([k, v]) => `${k}=${v}`).join('\n') : '';
}

function formToBlock(f: FormState): McpServerBlock | { error: FormError } {
  if (f.type === 'stdio') {
    if (!f.command.trim()) return { error: { field: 'command', message: 'Command is required for a stdio server' } };
    const block: McpStdioBlock = { type: 'stdio', command: f.command.trim() };
    const args = parseLines(f.args);
    if (args.length) block.args = args;
    const env = parseKeyVals(f.env, 'Env');
    if ('error' in env) return { error: { field: 'env', message: env.error } };
    if (Object.keys(env.values).length) block.env = env.values;
    return block;
  }
  if (!f.url.trim()) return { error: { field: 'url', message: 'URL is required for an http server' } };
  const block: McpHttpBlock = { type: 'http', url: f.url.trim() };
  const headers = parseKeyVals(f.headers, 'Headers');
  if ('error' in headers) return { error: { field: 'headers', message: headers.error } };
  if (Object.keys(headers.values).length) block.headers = headers.values;
  return block;
}

function blockToForm(name: string, block: McpServerBlock): FormState {
  if (block.type === 'stdio') {
    return {
      originalName: name, name, type: 'stdio',
      command: block.command, args: (block.args ?? []).join('\n'), env: stringifyKeyVals(block.env),
      url: '', headers: '',
    };
  }
  return {
    originalName: name, name, type: 'http',
    command: '', args: '', env: '',
    url: block.url, headers: stringifyKeyVals(block.headers),
  };
}

function summary(block: McpServerBlock): string {
  return block.type === 'stdio'
    ? [block.command, ...(block.args ?? [])].join(' ')
    : block.url;
}

export function McpView() {
  const [servers, setServers] = useState<Record<string, McpServerBlock> | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<FormError | null>(null);
  const formId = useId();
  const errorId = `${formId}-error`;
  const fieldId = (field: keyof FormState) => `${formId}-${field}`;
  const errorProps = (field: keyof FormState, hint = false) => {
    const invalid = error?.field === field;
    const hintId = hint ? `${fieldId(field)}-hint` : undefined;
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? [hintId, errorId].filter(Boolean).join(' ') : hintId,
    };
  };
  const [showHelp, setShowHelp] = useState(false);
  const [saving, setSaving] = useState(false);
  const origin = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const inForm = form !== null;
  useLayoutEffect(() => {
    if (inForm) document.getElementById(`${formId}-name`)?.focus();
    else origin.current?.focus({ preventScroll: true });
  }, [inForm, formId]);

  const refresh = useCallback(() => {
    window.shelfApi.mcp.list().then(setServers).catch(() => setServers({}));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => window.shelfApi.mcp.onChanged(refresh), [refresh]);

  const startAdd = (button: HTMLButtonElement) => { origin.current = button; setError(null); setForm({ ...EMPTY_FORM }); };
  const startEdit = (button: HTMLButtonElement, name: string, block: McpServerBlock) => { origin.current = button; setError(null); setForm(blockToForm(name, block)); };
  const cancel = () => { setForm(null); setError(null); };

  const save = async () => {
    if (!form || saving) return;
    if (!form.name.trim()) { setError({ field: 'name', message: 'Server name is required' }); return; }
    const block = formToBlock(form);
    if ('error' in block) { setError(block.error); return; }
    setSaving(true);
    try {
      const res = form.originalName == null
        ? await window.shelfApi.mcp.add(form.name.trim(), block)
        : await window.shelfApi.mcp.update(form.originalName, block, form.name.trim() !== form.originalName ? form.name.trim() : undefined);
      if (!res.ok) { setError({ message: res.error ?? 'Save failed' }); return; }
      if (form.originalName !== form.name.trim()) origin.current = addButton.current;
      cancel();
      refresh();
    } catch (cause) {
      setError({ message: String(cause) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (name: string) => {
    const confirmed = await window.shelfApi.dialog.confirm(
      'Remove MCP server',
      `Remove "${name}" from Shelf's app-level MCP configuration? Reconnect running agents to apply the change.`,
      'Remove',
    );
    if (!confirmed) return;
    await window.shelfApi.mcp.remove(name);
    refresh();
  };

  const entries = Object.entries(servers ?? {});
  const set = (patch: Partial<FormState>) => {
    if (error && (!error.field || error.field in patch || 'type' in patch)) setError(null);
    setForm(current => current && { ...current, ...patch });
  };

  const help = showHelp && (
    <p className="web-settings-hint mcp-help">
      These run on <strong>whichever machine the agent runs on</strong> (local, or your SSH/Docker/WSL worker) — the
      command and any env vars must exist <strong>there</strong>. Env/header values may reference environment
      variables as <code>{'${VAR}'}</code> (resolved on the worker — recommended over pasting literal secrets). This
      config is <strong>additive</strong> on top of the agent's native MCP, not a replacement.
    </p>
  );

  return (
    <RightPanel
      className="mcp-view"
      aria-label="MCP"
      onRequestClose={() => closeRightSidebar('mcp')}
      header={(
        <>
          {form && <RightPanelIconButton back disabled={saving} label="Back to MCP" icon={ArrowLeftIcon} onClick={cancel} />}
          <span className="right-panel-title">MCP</span>
        </>
      )}
      headerTrailing={<RightPanelIconButton label={showHelp ? 'Hide MCP help' : 'Show MCP help'} icon={HelpIcon}
        aria-pressed={showHelp} onClick={() => setShowHelp(v => !v)} />}
    >
      <div className="mcp-view-body" hidden={inForm}>
        <p className="web-settings-hint">
          External MCP servers the agent can use — set once, applies to every project and both agents (Claude &amp; Copilot).
        </p>
        {help}

        {servers === null ? (
          <PanelEmptyState>Loading…</PanelEmptyState>
        ) : entries.length === 0 ? (
          <PanelEmptyState>No MCP servers configured.</PanelEmptyState>
        ) : (
          <PanelList>
            {entries.map(([name, block]) => (
              <li key={name} className="mcp-list-item">
                <PanelListRow
                  title={<span className="mcp-list-name">{name}</span>}
                  subtitle={<span className="mcp-list-summary">{summary(block)}</span>}
                  meta={<StatusBadge>{block.type}</StatusBadge>}
                  actions={<>
                    <PanelButton onClick={event => startEdit(event.currentTarget, name, block)}>Edit</PanelButton>
                    <PanelButton variant="danger" onClick={() => void remove(name)}>Remove</PanelButton>
                  </>}
                />
              </li>
            ))}
          </PanelList>
        )}

        <PanelButton ref={addButton} className="mcp-add-btn" onClick={event => startAdd(event.currentTarget)}>+ Add server</PanelButton>
      </div>
      {form && <RightPanelDetail title={form.originalName === null ? 'Add server' : 'Edit server'}
        identity={form.name.trim() || undefined}
        metadata={<><div>Scope: All projects</div><div>Transport: {form.type}</div></>}
        actions={<><PanelButton className="mcp-form-cancel" onClick={cancel} disabled={saving}>Cancel</PanelButton>
          <span className="right-detail-spacer" />
          <PanelButton className="mcp-form-save" variant="primary" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</PanelButton></>}>
          {help}
          <fieldset disabled={saving} className="mcp-form focus-ring-fields" {...tabFieldScope}>
            <div className="mcp-form-row">
              <label htmlFor={fieldId('name')}>Name</label>
              <input id={fieldId('name')} {...errorProps('name')} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="github" />
              {error?.field === 'name' && <p id={errorId} className="mcp-form-error" role="alert">{error.message}</p>}
            </div>
            <div className="mcp-form-row">
              <label htmlFor={fieldId('type')}>Transport</label>
              <select id={fieldId('type')} value={form.type} onChange={(e) => set({ type: e.target.value as Transport })}>
                <option value="stdio">stdio (local process)</option>
                <option value="http">http (remote URL)</option>
              </select>
            </div>
            {form.type === 'stdio' ? (
              <>
                <div className="mcp-form-row">
                  <label htmlFor={fieldId('command')}>Command</label>
                  <input id={fieldId('command')} {...errorProps('command')} value={form.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx" />
                  {error?.field === 'command' && <p id={errorId} className="mcp-form-error" role="alert">{error.message}</p>}
                </div>
                <div className="mcp-form-row">
                  <label htmlFor={fieldId('args')}>Args</label>
                  <span id={`${fieldId('args')}-hint`} className="mcp-form-hint">one per line</span>
                  <textarea id={fieldId('args')} {...errorProps('args', true)} value={form.args} onChange={(e) => set({ args: e.target.value })} rows={3} placeholder={'-y\n@modelcontextprotocol/server-everything'} />
                </div>
                <div className="mcp-form-row">
                  <label htmlFor={fieldId('env')}>Env</label>
                  <span id={`${fieldId('env')}-hint`} className="mcp-form-hint">KEY=value per line; {'${VAR}'} allowed</span>
                  <textarea id={fieldId('env')} {...errorProps('env', true)} value={form.env} onChange={(e) => set({ env: e.target.value })} rows={2} placeholder={'GITHUB_TOKEN=${GITHUB_TOKEN}'} />
                  {error?.field === 'env' && <p id={errorId} className="mcp-form-error" role="alert">{error.message}</p>}
                </div>
              </>
            ) : (
              <>
                <div className="mcp-form-row">
                  <label htmlFor={fieldId('url')}>URL</label>
                  <input id={fieldId('url')} {...errorProps('url')} value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/mcp" />
                  {error?.field === 'url' && <p id={errorId} className="mcp-form-error" role="alert">{error.message}</p>}
                </div>
                <div className="mcp-form-row">
                  <label htmlFor={fieldId('headers')}>Headers</label>
                  <span id={`${fieldId('headers')}-hint`} className="mcp-form-hint">KEY=value per line; {'${VAR}'} allowed</span>
                  <textarea id={fieldId('headers')} {...errorProps('headers', true)} value={form.headers} onChange={(e) => set({ headers: e.target.value })} rows={2} placeholder={'Authorization=Bearer ${API_TOKEN}'} />
                  {error?.field === 'headers' && <p id={errorId} className="mcp-form-error" role="alert">{error.message}</p>}
                </div>
              </>
            )}
            {error && !error.field && <p className="mcp-form-error" role="alert">{error.message}</p>}
          </fieldset>
      </RightPanelDetail>}
    </RightPanel>
  );
}
