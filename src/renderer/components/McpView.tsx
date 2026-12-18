import { PanelButton, PanelEmptyState, PanelList, PanelListRow, StatusBadge } from './PanelContent';
import { useEffect, useState, useCallback, useId, useLayoutEffect, useRef } from 'react';
import { tabFieldScope } from '../utils/workspace-tab';
import { dismissOnEscape, hasRendererOverlay, moveMenuFocus } from '../utils/renderer-overlay';
import { closeRightSidebar } from '../store';
import type { McpServerBlock, McpStdioBlock, McpHttpBlock } from '@shared/mcp';
import { RightPanel, RightPanelIconButton } from './RightPanel';
import { DetailPopover, RightPanelDetail } from './RightPanelDetail';
import { ArrowLeftIcon, InfoIcon, MoreIcon, PlusIcon } from './icons';

// App-level MCP servers manager (right sidebar — sibling to the Skills panel:
// both are App-layer, Shelf-managed, fed to the agent).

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

function focusWhenPopoverOpens(node: HTMLElement | null) {
  // Native popovers use the autofocus attribute when they enter the top layer.
  if (node) node.autofocus = true;
}

function McpHelp() {
  return <>
    <p>Shelf's external MCP servers apply to all projects and supplement the agent's native MCP configuration.</p>
    <p>Stdio commands run where the agent runs, such as locally or on an SSH, Docker or WSL worker.</p>
    <p>Env and header values can use <code>{'${VAR}'}</code> references. Define those variables in the agent's
      environment so Shelf can resolve them there.</p>
  </>;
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
  const [saving, setSaving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const focusOnList = useRef<string | null | undefined>(undefined);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const inForm = form !== null;
  useLayoutEffect(() => {
    if (inForm) document.getElementById(`${formId}-name`)?.focus();
  }, [inForm, formId]);
  useLayoutEffect(() => {
    if (inForm || focusOnList.current === undefined) return;
    const target = focusOnList.current;
    focusOnList.current = undefined;
    const row = target === null ? undefined : rowButtons.current.get(target);
    (row ?? addButton.current)?.focus();
  }, [inForm, servers]);

  const refresh = useCallback(async (focus?: string | null) => {
    const latest = await window.shelfApi.mcp.list().catch(() => ({}));
    if (focus !== undefined) focusOnList.current = focus;
    setServers(latest);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => window.shelfApi.mcp.onChanged(() => { void refresh(); }), [refresh]);

  const returnToList = (name: string | null) => {
    focusOnList.current = name;
    setForm(null);
    setError(null);
  };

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
      await refresh();
      returnToList(form.name.trim());
    } catch (cause) {
      setError({ message: String(cause) });
    } finally {
      setSaving(false);
    }
  };

  const entries = Object.entries(servers ?? {});
  const remove = async (name: string) => {
    setRemoveError(null);
    try {
      const confirmed = await window.shelfApi.dialog.confirm(
        'Remove MCP server',
        `Remove "${name}" from Shelf's app-level MCP configuration? Reconnect running agents to apply the change.`,
        'Remove',
      );
      if (!confirmed) return;
      const index = entries.findIndex(([entry]) => entry === name);
      await window.shelfApi.mcp.remove(name);
      await refresh(entries[index + 1]?.[0] ?? entries[index - 1]?.[0] ?? null);
    } catch {
      setRemoveError('Could not remove the MCP server. Try again.');
    }
  };

  const cancel = () => { if (form) returnToList(form.originalName); };
  const set = (patch: Partial<FormState>) => {
    if (error && (!error.field || error.field in patch || 'type' in patch)) setError(null);
    setForm(current => current && { ...current, ...patch });
  };

  return (
    <RightPanel
      className="mcp-view"
      aria-label="MCP"
      onRequestClose={() => closeRightSidebar('mcp')}
      onKeyDown={event => {
        if (!inForm) moveMenuFocus(event);
        else if (!saving && !hasRendererOverlay()) dismissOnEscape(event, cancel);
      }}
      header={(
        <>
          {form && <RightPanelIconButton back disabled={saving} label="Back to MCP" icon={ArrowLeftIcon} onClick={cancel} />}
          <span className="right-panel-title">MCP</span>
        </>
      )}
      headerTrailing={!form && <>
        <DetailPopover label="MCP help" icon={InfoIcon} alignToPanelEnd>
          <div ref={focusWhenPopoverOpens} className="mcp-help" tabIndex={0}>
            <McpHelp />
          </div>
        </DetailPopover>
        <RightPanelIconButton ref={addButton} label="Add server" icon={PlusIcon} onClick={() => setForm({ ...EMPTY_FORM })} />
      </>}
    >
      <div className="mcp-view-body" hidden={inForm}>
        {removeError && <p className="mcp-form-error" role="alert">{removeError}</p>}
        {servers === null ? (
          <PanelEmptyState>Loading…</PanelEmptyState>
        ) : entries.length === 0 ? (
          <PanelEmptyState>No MCP servers configured.</PanelEmptyState>
        ) : (
          <PanelList>
            {entries.map(([name, block]) => (
              <li key={name} className="mcp-list-item">
                <PanelListRow className="mcp-list-row"
                  title={<span className="mcp-list-name">{name}</span>}
                  subtitle={<span className="mcp-list-summary">{summary(block)}</span>}
                  meta={<StatusBadge>{block.type}</StatusBadge>}
                  button={{
                    'aria-label': `Edit ${name}`,
                    ref: node => {
                      if (node) rowButtons.current.set(name, node);
                      else rowButtons.current.delete(name);
                    },
                    onClick: () => setForm(blockToForm(name, block)),
                  }}
                  actions={<DetailPopover label="More actions" icon={MoreIcon}>
                    {close => <PanelButton ref={focusWhenPopoverOpens} variant="danger"
                      onClick={() => { close(); void remove(name); }}>Remove</PanelButton>}
                  </DetailPopover>}
                />
              </li>
            ))}
          </PanelList>
        )}
      </div>
      {form && <RightPanelDetail title={form.originalName === null ? 'Add server' : 'Edit server'}
        identity={form.name.trim() || undefined}
        metadataPopover={{ alignToPanelEnd: true, focusPopover: true }}
        metadata={<div className="mcp-form-details">
          <div>Scope: All projects</div>
          <div>Transport: {form.type}</div>
          <div className="mcp-help"><McpHelp /></div>
        </div>}
        actions={<><PanelButton className="mcp-form-cancel" onClick={cancel} disabled={saving}>Cancel</PanelButton>
          <span className="right-detail-spacer" />
          <PanelButton className="mcp-form-save" variant="primary" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</PanelButton></>}>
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
