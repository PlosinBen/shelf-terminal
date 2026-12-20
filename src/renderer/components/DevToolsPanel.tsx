import { CheckIcon, CopyIcon } from './icons';
import { useEffect, useRef, useState } from 'react';
import { useStore, closeRightSidebar } from '../store';
import { RightPanel } from './RightPanel';
import { PanelButton } from './PanelContent';

// ── Tool definitions ──

type ToolId = 'base64' | 'json' | 'url' | 'uuid' | 'timestamp' | 'hash';

interface ToolDef {
  id: ToolId;
  label: string;
}

const TOOLS: ToolDef[] = [
  { id: 'base64', label: 'Base64' },
  { id: 'json', label: 'JSON' },
  { id: 'url', label: 'URL Encode' },
  { id: 'uuid', label: 'UUID' },
  { id: 'timestamp', label: 'Timestamp' },
  { id: 'hash', label: 'Hash' },
];

// ── Tool logic ──

type ToolResult = string | { error: string };

function base64Encode(input: string): ToolResult {
  try { return btoa(unescape(encodeURIComponent(input))); }
  catch { return { error: 'Failed to encode' }; }
}

function base64Decode(input: string): ToolResult {
  try { return decodeURIComponent(escape(atob(input.trim()))); }
  catch { return { error: 'Invalid Base64' }; }
}

function jsonFormat(input: string): ToolResult {
  try { return JSON.stringify(JSON.parse(input), null, 2); }
  catch { return { error: 'Invalid JSON' }; }
}

function jsonMinify(input: string): ToolResult {
  try { return JSON.stringify(JSON.parse(input)); }
  catch { return { error: 'Invalid JSON' }; }
}

function urlDecode(input: string): ToolResult {
  try { return decodeURIComponent(input); }
  catch { return { error: 'Invalid URL encoding' }; }
}

function timestampConvert(input: string): ToolResult {
  const trimmed = input.trim();
  if (!trimmed) {
    const now = Date.now();
    return `${Math.floor(now / 1000)} (ms: ${now})`;
  }
  // Try as number (unix timestamp)
  const n = Number(trimmed);
  if (!isNaN(n)) {
    const ms = n < 1e12 ? n * 1000 : n;
    const d = new Date(ms);
    if (isNaN(d.getTime())) return { error: 'Invalid timestamp' };
    return `${d.toISOString()} (${d.toLocaleString()})`;
  }
  // Try as date string
  const d = new Date(trimmed);
  if (isNaN(d.getTime())) return { error: 'Invalid date or timestamp' };
  const sec = Math.floor(d.getTime() / 1000);
  return `${sec} (ms: ${d.getTime()})`;
}

async function computeHash(input: string, algo: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest(algo, data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function runTool(id: ToolId, input: string, action: string): Promise<ToolResult> {
  switch (id) {
    case 'base64': return action === 'encode' ? base64Encode(input) : base64Decode(input);
    case 'json': return action === 'format' ? jsonFormat(input) : jsonMinify(input);
    case 'url':
      if (action === 'decode') return urlDecode(input);
      try { return encodeURIComponent(input); }
      catch { return { error: 'Could not encode URL' }; }
    case 'uuid':
      try { return crypto.randomUUID(); }
      catch { return { error: 'Could not generate UUID' }; }
    case 'timestamp': return timestampConvert(input);
    case 'hash':
      try { return await computeHash(input, action); }
      catch { return { error: 'Could not compute hash' }; }
  }
}

// Tools that need multi-line input/output use textarea; others use single-line input
function needsTextarea(id: ToolId): boolean {
  return id === 'base64' || id === 'json' || id === 'url' || id === 'hash';
}

// ── Per-tool section components ──

function ToolSection({ id, label, expanded, onToggle }: { id: ToolId; label: string; expanded: boolean; onToggle: () => void }) {
  const [input, setInput] = useState('');
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [copyFeedback, setCopyFeedback] = useState<{ status: 'success' | 'error' }>();
  const runAttempt = useRef(0);
  const copyAttempt = useRef(0);

  useEffect(() => {
    if (copyFeedback?.status !== 'success') return;
    const timer = setTimeout(() => setCopyFeedback(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copyFeedback]);

  const copyOutput = async (value: string) => {
    const attempt = ++copyAttempt.current;
    setCopyFeedback(undefined);
    try {
      await navigator.clipboard.writeText(value);
      if (attempt === copyAttempt.current) setCopyFeedback({ status: 'success' });
    } catch {
      if (attempt === copyAttempt.current) setCopyFeedback({ status: 'error' });
    }
  };

  const run = async (action: string) => {
    const attempt = ++runAttempt.current;
    setError(undefined);
    const result = await runTool(id, input, action);
    if (attempt !== runAttempt.current) return;
    if (typeof result !== 'string') {
      setError(result.error);
      return;
    }
    copyAttempt.current++;
    setCopyFeedback(undefined);
    setOutput(result);
  };

  return (
    <div className="devtools-section">
      <button className="devtools-section-header" onClick={onToggle}>
        <span className="devtools-section-arrow">{expanded ? '▼' : '▶'}</span>
        <span>{label}</span>
      </button>
      {expanded && (
        <div className="devtools-section-body">
          {id !== 'uuid' && (
            needsTextarea(id)
              ? <textarea
                  className="devtools-textarea"
                  placeholder="Input..."
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  rows={8}
                />
              : <input
                  className="devtools-input"
                  placeholder={id === 'timestamp' ? 'Unix timestamp...' : 'Input...'}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
          )}
          <div className="devtools-actions">
            <ToolActions id={id} onAction={run} />
          </div>
          {error && <p className="devtools-feedback devtools-error" role="alert">{error}</p>}
          {output === '' && <p className="devtools-feedback" role="status">Result is empty</p>}
          {output && (
            <div className="devtools-output-wrap">
              {needsTextarea(id)
                ? <textarea
                    className="devtools-textarea devtools-output"
                    value={output}
                    readOnly
                    rows={8}
                  />
                : <input
                    className="devtools-input devtools-output"
                    value={output}
                    readOnly
                  />
              }
              <button className="devtools-copy-btn" onClick={() => copyOutput(output)} title="Copy" aria-label="Copy"
                aria-description={copyFeedback?.status === 'success' ? 'Copied' : undefined}>
                {copyFeedback?.status === 'success' ? <CheckIcon /> : <CopyIcon />}
              </button>
            </div>
          )}
          {copyFeedback?.status === 'error' && (
            <p className="devtools-feedback devtools-error" role="alert">Could not copy result</p>
          )}
        </div>
      )}
    </div>
  );
}

function ToolActions({ id, onAction }: { id: ToolId; onAction: (action: string) => void }) {
  switch (id) {
    case 'base64':
      return (
        <>
          <PanelButton variant="secondary" onClick={() => onAction('encode')}>Encode</PanelButton>
          <PanelButton variant="secondary" onClick={() => onAction('decode')}>Decode</PanelButton>
        </>
      );
    case 'json':
      return (
        <>
          <PanelButton variant="secondary" onClick={() => onAction('format')}>Format</PanelButton>
          <PanelButton variant="secondary" onClick={() => onAction('minify')}>Minify</PanelButton>
        </>
      );
    case 'url':
      return (
        <>
          <PanelButton variant="secondary" onClick={() => onAction('encode')}>Encode</PanelButton>
          <PanelButton variant="secondary" onClick={() => onAction('decode')}>Decode</PanelButton>
        </>
      );
    case 'uuid':
      return <PanelButton variant="secondary" onClick={() => onAction('generate')}>Generate</PanelButton>;
    case 'timestamp':
      return <PanelButton variant="secondary" onClick={() => onAction('convert')}>Convert</PanelButton>;
    case 'hash':
      return (
        <>
          <PanelButton variant="secondary" onClick={() => onAction('SHA-256')}>SHA-256</PanelButton>
          <PanelButton variant="secondary" onClick={() => onAction('SHA-1')}>SHA-1</PanelButton>
          <PanelButton variant="secondary" onClick={() => onAction('SHA-512')}>SHA-512</PanelButton>
        </>
      );
  }
}

// ── Main panel ──

export function DevToolsPanel() {
  const { devToolsVisible } = useStore();
  const [expandedTools, setExpandedTools] = useState<Set<ToolId>>(new Set(['base64']));

  const toggle = (id: ToolId) => {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!devToolsVisible) return null;

  return (
    <RightPanel
      className="devtools-panel"
      aria-label="Dev Tools"
      onRequestClose={() => closeRightSidebar('devtools')}
      header={<span className="right-panel-title">Dev Tools</span>}
    >
      <div className="devtools-body">
        {TOOLS.map((tool) => (
          <ToolSection
            key={tool.id}
            id={tool.id}
            label={tool.label}
            expanded={expandedTools.has(tool.id)}
            onToggle={() => toggle(tool.id)}
          />
        ))}
      </div>
    </RightPanel>
  );
}
