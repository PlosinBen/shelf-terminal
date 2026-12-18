import type { AgentDiff } from '@shared/agent-diff';
import { EXECUTION_STATE as ES, EXECUTION_LABEL } from '@shared/agent-execution';
import React, { useState, useMemo, useContext, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { AgentMsg } from '@shared/agent-history';
import { isConsultationFoldLabel } from '@shared/agent-consultation';
import { AGENT_EXIT_INTERRUPTED_LABEL } from '@shared/app-exit';
import { MCP_TOOL_CARD_LABEL } from '@shared/mcp';
import { AgentDisplayContext } from './agent/AgentDisplayContext';
import { AgentInputSourceHeader } from './agent/AgentInputSourceHeader';
import { HistoryImage } from './agent/HistoryImage';
import { ReplyImage } from './agent/ReplyImage';
import { CopyIcon } from './CopyIcon';
import { observeMessageResize } from './agent-message-resize';
import { renderMarkdown, REPLY_IMAGE_REFERENCE } from '../utils/markdown';
import { alignLineDiff, type DiffRow } from '../utils/line-diff';
import type { AgentDisplayMode, AgentDisplayKey } from '@shared/types';
import { DEFAULT_AGENT_DISPLAY } from '@shared/types';
import { DEFAULT_COMMAND_PREVIEW_LINES, validCommandPreviewLines } from '@shared/defaults';

export type { AgentMsg } from '@shared/agent-history';

function truncateLines(text: string, max: number): { lines: string[]; remaining: number } {
  const all = text.split('\n');
  if (all.length <= max) return { lines: all, remaining: 0 };
  return { lines: all.slice(0, max), remaining: all.length - max };
}

function SideBySideDiff({ rows, oldStart = 1, newStart = 1 }: { rows: DiffRow[]; oldStart?: number; newStart?: number }) {
  // Legacy snippets start at 1; hunks supply their original file positions.
  let oldLine = oldStart - 1;
  let newLine = newStart - 1;
  const annotated = rows.map((row) => {
    const showOld = row.old !== null;
    const showNew = row.new !== null;
    if (showOld) oldLine++;
    if (showNew) newLine++;
    return { ...row, oldLine: showOld ? oldLine : null, newLine: showNew ? newLine : null };
  });
  return (
    <div className="agent-diff-sbs">
      <div className="agent-diff-sbs-panel agent-diff-sbs-panel-left">
        {annotated.map((row, i) => (
          <div key={i} className={`agent-diff-sbs-row agent-diff-sbs-${row.kind}`}>
            <span className="agent-diff-sbs-ln">{row.oldLine ?? ''}</span>
            <span className="agent-diff-sbs-cell">{row.old !== null ? row.old : ' '}</span>
          </div>
        ))}
      </div>
      <div className="agent-diff-sbs-panel agent-diff-sbs-panel-right">
        {annotated.map((row, i) => (
          <div key={i} className={`agent-diff-sbs-row agent-diff-sbs-${row.kind}`}>
            <span className="agent-diff-sbs-ln">{row.newLine ?? ''}</span>
            <span className="agent-diff-sbs-cell">{row.new !== null ? row.new : ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiffBody({ diff }: { diff: AgentDiff }) {
  const content = useMemo(() => {
    if (!('hunks' in diff)) {
      const rows = alignLineDiff(diff.oldString.split('\n'), diff.newString.split('\n'));
      return <SideBySideDiff rows={rows} />;
    }

    return diff.hunks.map((hunk, index) => (
      <div className="agent-diff-hunk" key={index}>
        <div className="agent-diff-hunk-range">
          {`@@ -${hunk.oldStart},${hunk.oldLines.length} +${hunk.newStart},${hunk.newLines.length} @@`}
        </div>
        <SideBySideDiff rows={alignLineDiff(hunk.oldLines, hunk.newLines)} oldStart={hunk.oldStart} newStart={hunk.newStart} />
      </div>
    ));
  }, [diff]);

  return <FoldReadingBody>{content}</FoldReadingBody>;
}

interface FoldHeaderProps {
  label: string;
  subtitle?: string;
  isExpanded: boolean;
  onToggle: () => void;
  summary?: boolean;
  tabIndex?: number;
}

/** Shared header for all fold_* variants: chevron + label + subtitle.
 *  Subtitle truncates via CSS (white-space + text-overflow:ellipsis); the
 *  full string lives in the `title` attribute so users get the original on
 *  hover regardless of viewport width. */
function FoldHeader({ label, subtitle, isExpanded, onToggle, summary, tabIndex }: FoldHeaderProps) {
  const Header = summary ? 'div' : 'button';
  return (
    <Header className="fold-header" onClick={summary ? undefined : onToggle}
      style={summary ? { cursor: 'default' } : undefined}
      {...(!summary ? { type: 'button' as const, 'aria-expanded': isExpanded, tabIndex } : {})}>
      {summary
        ? <span className="agent-chevron-spacer" aria-hidden="true">&#9654;</span>
        : <span aria-hidden="true" className={`agent-chevron ${isExpanded ? 'expanded' : ''}`}>&#9654;</span>}
      <span className="fold-label" title={label}>{label}</span>
      {subtitle && (
        <span className="fold-subtitle" title={subtitle}>{subtitle}</span>
      )}
    </Header>
  );
}

function CopyButton({ target, onCopy }: {
  target: 'details' | 'output' | 'code block' | 'inline code';
  onCopy: () => Promise<boolean>;
}) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  const handleCopy = async () => {
    const success = await onCopy();
    clearTimeout(resetTimer.current);
    setCopied(success);
    if (success) resetTimer.current = setTimeout(() => setCopied(false), 1500);
  };
  const label = `Copy ${target}`;
  const className = target === 'inline code' ? 'reply-inline-copy-button' : 'fold-copy-button';
  return <button type="button" className={className} aria-label={label} title={copied ? 'Copied' : label}
    data-copied={copied} onClick={() => void handleCopy()}>
    <CopyIcon copied={copied} />
  </button>;
}

function FoldReadingToggle({ expanded, label, onToggle }: { expanded: boolean; label: string; onToggle: () => void }) {
  return <div className="fold-reading-controls">
    <button type="button" aria-expanded={expanded} aria-label={label} title={label} onClick={onToggle}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m5 6 7 6 7-6m-14 6 7 6 7-6" />
      </svg>
    </button>
  </div>;
}

function observeReadingOverflow(viewport: HTMLElement, content: Element, setOverflows: (value: boolean) => void) {
  const measure = () => setOverflows(viewport.scrollHeight > viewport.clientHeight);
  measure();
  return observeMessageResize(measure, viewport, content);
}

function FoldReadingBody({ children }: { children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) return;
    return observeReadingOverflow(viewportRef.current!, contentRef.current!, setOverflows);
  }, [expanded]);

  return <>
    <div ref={viewportRef} className="fold-body fold-body-diff fold-reading-body"
      data-preview={!expanded} tabIndex={overflows && !expanded ? 0 : undefined}>
      <div ref={contentRef} className="fold-reading-content">{children}</div>
    </div>
    {(overflows || expanded) && <FoldReadingToggle expanded={expanded}
      label={expanded ? 'Show preview' : 'Show full diff'}
      onToggle={() => setExpanded(!expanded)} />}
  </>;
}

/** A card reveals details on its first failure per mount (agent-ui#5). */
function useFoldExpansion(hasFailureDetails: boolean, defaultExpanded: boolean) {
  const [expansion, setExpansion] = useState({ failureSeen: hasFailureDetails, choice: null as boolean | null });
  if (hasFailureDetails && !expansion.failureSeen) {
    setExpansion({ failureSeen: true, choice: true });
  }
  const isExpanded = expansion.choice ?? (hasFailureDetails || defaultExpanded);
  const toggle = () => setExpansion(current => ({ ...current, choice: !isExpanded }));
  return { isExpanded, toggle };
}

/** Raw output controls are provider-independent. */
function CodeFold({ message, settingMode, nested }: {
  message: Extract<AgentMsg, { type: 'fold_code' }>;
  settingMode: AgentDisplayMode;
  nested?: AgentMsg[];
}) {
  const execution = message.execution;
  const exitCode = execution?.exitCode;
  const exitedNonzero = execution?.state === ES.FAILED && exitCode !== undefined && exitCode !== 0;
  // Older Codex cards persisted a generic banner derived from the same exit code.
  const errorMessage = exitedNonzero && message.errorMessage === `Command failed with exit code ${exitCode}`
    ? undefined : message.errorMessage;
  const hasError = !!message.errorMessage || (message.execution !== undefined &&
    [ES.FAILED, ES.DECLINED, ES.INTERRUPTED, ES.UNKNOWN].some(state => state === message.execution!.state));
  // An explicit empty body is settled, unlike an absent (pending) body.
  const hasSeparateDetails = message.details !== undefined;
  const details = hasSeparateDetails ? message.details : message.subtitle;
  const summary = message.body?.content === '' && !message.details && !nested?.length;
  const expansion = useFoldExpansion(hasError, settingMode === 'expanded');
  const isExpanded = !summary && expansion.isExpanded;
  const [fullOutput, setFullOutput] = useState(false);
  const [wrapsPastPreview, setWrapsPastPreview] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const previewRef = useRef<HTMLSpanElement>(null);
  const output = message.body?.content ?? '';
  const { commandPreviewLines } = useContext(AgentDisplayContext);
  const limit = validCommandPreviewLines(commandPreviewLines) ? commandPreviewLines : DEFAULT_COMMAND_PREVIEW_LINES;
  const preview = useMemo(() => truncateLines(output, limit), [output, limit]);
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (!el || preview.remaining) return;
    const measure = () => setWrapsPastPreview(el.scrollHeight > el.clientHeight);
    measure();
    return observeMessageResize(measure, el);
  }, [isExpanded, fullOutput, preview]);
  const toggleLabel = fullOutput ? 'Show preview' : preview.remaining
    ? `Show full output (${preview.lines.length + preview.remaining} lines)` : 'Show full output';
  const copy = async (text: string, target: 'details' | 'output') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('');
      return true;
    } catch {
      console.warn('Could not copy fold content', { msgId: message.id, target });
      setCopyStatus(`Could not copy ${target}. Please select and copy the text manually.`);
      return false;
    }
  };
  return (
    <div className="agent-msg agent-msg-fold">
      <FoldHeader label={message.label} subtitle={isExpanded && !hasSeparateDetails ? undefined : message.subtitle} isExpanded={isExpanded} summary={summary}
        onToggle={expansion.toggle} />
      {execution && execution.state !== ES.SUCCEEDED && <div className="fold-execution" data-state={execution.state}>
        {exitedNonzero ? `Exited with code ${exitCode}` :
          `${EXECUTION_LABEL[execution.state]}${exitCode === undefined ? '' : ` · exit ${exitCode}`}`}
      </div>}
      {errorMessage && <div className="fold-error-banner">{errorMessage}</div>}
      {isExpanded && <>
        {details && <div className="fold-body-container">
          <CopyButton target="details" onCopy={() => copy(details, 'details')} />
          <pre className="fold-body fold-command-text" tabIndex={0} aria-label="Details">{details}</pre>
        </div>}
        {nested && nested.length > 0 && <div className="agent-subagent-nested">
          {nested.map(child => <AgentMessage key={child.id} message={child} />)}
        </div>}
        {output && <div className="fold-body-container">
          <CopyButton target="output" onCopy={() => copy(output, 'output')} />
          <pre className="fold-body fold-body-code" data-preview={!fullOutput} tabIndex={fullOutput ? 0 : undefined} aria-label="Output">
            {fullOutput ? output : <span ref={previewRef} style={{ maxHeight: `${limit}lh` }}>{preview.lines.join('\n')}</span>}
          </pre>
          {(preview.remaining > 0 || wrapsPastPreview || fullOutput) && <FoldReadingToggle expanded={fullOutput}
            label={toggleLabel} onToggle={() => setFullOutput(!fullOutput)} />}
        </div>}
        {copyStatus && <div className="fold-copy-status" role="status">{copyStatus}</div>}
      </>}
    </div>
  );
}

interface Props {
  message: AgentMsg;
  replyImageTabId?: string;
  cwd?: string;
  /** Subagent activity emitted under this message's tool_use (Agent/Task card).
   *  Rendered inside the card's expand area so a subagent has one nested home
   *  instead of flat rows in the main list. See subagent-display. */
  nested?: AgentMsg[];
}

function CodeBlockPreview({ code }: { code: HTMLElement | React.RefObject<HTMLElement | null> }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const content = code instanceof HTMLElement ? code : code.current!;
    const pre = content.parentElement!;
    if (expanded) return;
    pre.dataset.preview = 'true';
    const disconnect = observeReadingOverflow(pre, content, setOverflows);
    return () => {
      disconnect();
      delete pre.dataset.preview;
    };
  }, [code, expanded]);

  return (overflows || expanded) && <FoldReadingToggle expanded={expanded}
    label={expanded ? 'Show preview' : 'Show full code block'}
    onToggle={() => setExpanded(!expanded)} />;
}

function McpTextBlock({ content }: { content: string }) {
  const [copyFailed, setCopyFailed] = useState(false);
  const code = useRef<HTMLElement>(null);
  return <>
    <div className="reply-block-copy">
      <pre className="mcp-tool-text"><code ref={code}>{content}</code></pre>
      <CopyButton target="code block" onCopy={async () => {
        try {
          await navigator.clipboard.writeText(content);
          setCopyFailed(false);
          return true;
        } catch {
          setCopyFailed(true);
          return false;
        }
      }} />
      <CodeBlockPreview code={code} />
    </div>
    {copyFailed && <div className="fold-copy-status" role="status">Could not copy code. Please select and copy the text manually.</div>}
  </>;
}

function McpToolMarkdown({ content }: { content: string }) {
  // Codex serializes arguments as JSON, so embedded string newlines cannot
  // collide with the section delimiter. This also covers persisted cards.
  const sections = /^Arguments:\n```json\n([\s\S]*?)\n```(?:\n\nResult:\n([\s\S]*))?$/.exec(content);
  if (!sections) return <MessageMarkdown content={content} />;
  const [, args, result] = sections;
  const hasCodeFence = result && /^ {0,3}(?:`{3,}|~{3,})/m.test(result);
  return <div className="agent-markdown mcp-tool-markdown">
    <p>Arguments:</p>
    <McpTextBlock content={args} />
    {result && <>
      <p>Result:</p>
      {hasCodeFence ? <MessageMarkdown content={result} /> : <McpTextBlock content={result} />}
    </>}
  </div>;
}

function MessageMarkdown({ content, streaming, codeControls = true, inlineCopy = false, replyImageTabId }: {
  content: string;
  streaming?: boolean;
  codeControls?: boolean;
  inlineCopy?: boolean;
  replyImageTabId?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [targets, setTargets] = useState<Array<{ wrapper: HTMLElement; code: HTMLElement }>>([]);
  const [inlineTargets, setInlineTargets] = useState<Array<{ code: HTMLElement; tail: HTMLElement; text: string }>>([]);
  const [images, setImages] = useState<Array<{ host: HTMLElement; alt: string; reference: string }>>([]);
  const [failed, setFailed] = useState(false);
  const replyImages = !!replyImageTabId && !streaming;
  const body = useMemo(() => <div ref={root} className="agent-msg-content agent-markdown"
    dangerouslySetInnerHTML={{ __html: renderMarkdown(content, { replyImages }) }} />, [content, replyImages]);

  useLayoutEffect(() => {
    if (!replyImages || !root.current) {
      setImages(current => current.length ? [] : current);
      return;
    }
    const next = Array.from(root.current.querySelectorAll<HTMLElement>(`[${REPLY_IMAGE_REFERENCE}]`))
      .slice(0, 16).map(host => ({
        host,
        alt: host.firstElementChild?.textContent ?? '',
        reference: host.getAttribute(REPLY_IMAGE_REFERENCE)!,
      }));
    setImages(current => current.length || next.length ? next : current);
  }, [body, replyImages]);

  useLayoutEffect(() => {
    const contentElement = root.current;
    if (contentElement) {
      for (const link of contentElement.querySelectorAll<HTMLAnchorElement>('a[href]')) link.tabIndex = -1;
    }
    if (streaming || !codeControls || !contentElement) {
      setTargets([]);
      return;
    }
    const next: typeof targets = [];
    for (const code of contentElement.querySelectorAll<HTMLElement>('pre > code')) {
      if (code.closest('a, button, code code')) continue;
      const pre = code.parentElement!;
      const wrapper = document.createElement('div');
      wrapper.className = 'reply-block-copy';
      pre.replaceWith(wrapper);
      wrapper.append(pre);
      next.push({ wrapper, code });
    }
    setTargets(next);
    return () => {
      for (const { wrapper } of next) wrapper.replaceWith(wrapper.firstChild!);
    };
  }, [body, streaming, codeControls]);

  useLayoutEffect(() => {
    if (!inlineCopy || streaming || !root.current) {
      setInlineTargets(current => current.length ? [] : current);
      return;
    }
    const next: typeof inlineTargets = [];
    for (const code of root.current.querySelectorAll('code')) {
      if (code.closest('pre, a, button, code code')) continue;
      const text = code.textContent ?? '';
      if (!text) continue;
      // Keep a short suffix with the icon while letting longer paths wrap.
      const tailText = text.match(/[^\s./-]{1,9}\s*$/u)?.[0] ?? text.match(/.$/su)![0];
      const tail = document.createElement('span');
      tail.className = 'reply-inline-copy-tail';
      tail.textContent = tailText;
      code.classList.add('reply-inline-copy');
      const prefix = text.slice(0, -tailText.length);
      if (prefix) code.replaceChildren(prefix, document.createElement('wbr'), tail);
      else code.replaceChildren(tail);
      next.push({ code, tail, text });
    }
    setInlineTargets(current => current.length || next.length ? next : current);
    return () => {
      for (const { code, text } of next) {
        code.classList.remove('reply-inline-copy');
        code.textContent = text;
      }
    };
  }, [body, inlineCopy, streaming]);

  const copyCode = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  };

  return <>{body}{replyImageTabId && images.map(({ host, alt, reference }, index) => createPortal(
    <ReplyImage host={host} tabId={replyImageTabId} alt={alt} reference={reference} />, host, String(index)))}
    {inlineTargets.map(({ tail, text }) => createPortal(
      <CopyButton target="inline code" onCopy={() => copyCode(text)} />, tail))}
    {targets.map(({ wrapper, code }, index) => createPortal(
    <><CopyButton target="code block" onCopy={() => copyCode(code.textContent ?? '')} />
      <CodeBlockPreview code={code} /></>, wrapper, String(index)))}
    {failed && <div className="fold-copy-status" role="status">Could not copy code. Please select and copy the text manually.</div>}
  </>;
}

export function UserMessageContent({ content, inputMessage, images, files, previewImages }: Pick<
  Extract<AgentMsg, { type: 'user' }>, 'content' | 'inputMessage' | 'images' | 'files'
> & { previewImages?: boolean }) {
  const hasAttachments = !!(images?.length || files?.length);
  const imageAttachments = previewImages ? inputMessage?.attachments.filter(attachment => attachment.kind === 'image') : undefined;
  return <>
    <AgentInputSourceHeader source={inputMessage?.source} />
    {content && <div className="agent-msg-content">{content}</div>}
    {hasAttachments && (
      <div className="agent-msg-attachments">
        {images?.map((url, i) => previewImages
          ? <HistoryImage key={i} url={url} title={imageAttachments?.[i]?.name || `Image ${i + 1}`} />
          : <img key={i} src={url} className="agent-msg-image" alt={`attachment ${i + 1}`} />)}
        {files?.map((file) => (
          <span key={file.path} className="agent-msg-file-chip" title={file.path}>{file.displayPath}</span>
        ))}
      </div>
    )}
  </>;
}

export const AgentMessage = React.memo(function AgentMessage({ message, nested, replyImageTabId }: Props) {
  const agentDisplay = useContext(AgentDisplayContext);

  const resolveDisplayMode = (key: AgentDisplayKey): AgentDisplayMode => {
    return agentDisplay[key] ?? DEFAULT_AGENT_DISPLAY[key];
  };

  const isContentFold = message.type === 'fold_text' || message.type === 'fold_markdown' || message.type === 'fold_diff';
  const hasError = isContentFold && !!message.errorMessage;
  const hasDetails = isContentFold && (message.type === 'fold_diff'
    ? !!message.body
    : !!message.body?.content || (message.type === 'fold_text' && !!message.body && message.streaming === true));
  const summary = hasError && !hasDetails;
  const { isExpanded, toggle } = useFoldExpansion(hasError && hasDetails,
    isContentFold && resolveDisplayMode(message.type) === 'expanded');

  switch (message.type) {
    case 'reply':
      return (
        <div className="agent-msg agent-msg-reply">
          <MessageMarkdown content={message.content} streaming={message.streaming} inlineCopy replyImageTabId={replyImageTabId} />
          {message.streaming === true && <span className="agent-cursor" />}
          {message.exitInterrupted && <div className="agent-msg-system">{AGENT_EXIT_INTERRUPTED_LABEL}</div>}
        </div>
      );

    case 'note':
      // Provider sends pure content; renderer owns the leading marker so the
      // visual contract for "note" lives in one place. Same layering as
      // `error` red coloring and `reply` markdown rendering.
      return (
        <div className="agent-msg agent-msg-note">
          <span className="agent-msg-note__marker">▸</span>
          <span className="agent-msg-note__content">{message.content}</span>
        </div>
      );

    case 'system':
      return (
        <div className="agent-msg agent-msg-system">
          <span>{message.content}</span>
        </div>
      );

    case 'error':
      return (
        <div className="agent-msg agent-msg-error">
          <span className="agent-error-label">Error:</span>
          <span>{message.content}</span>
        </div>
      );

    case 'fold_text': {
      const streaming = message.streaming === true;
      return (
        <div className="agent-msg agent-msg-fold">
          <FoldHeader
            label={message.label}
            subtitle={message.subtitle}
            isExpanded={isExpanded}
            summary={summary}
            onToggle={toggle}
          />
          {hasError && (
            <div className="fold-error-banner">{message.errorMessage}</div>
          )}
          {message.exitInterrupted && <div className="fold-error-banner">{AGENT_EXIT_INTERRUPTED_LABEL}</div>}
          {isExpanded && !summary && message.body && (
            <div
              className="fold-body fold-body-text"
              data-tone={message.body.tone ?? 'normal'}
            >
              {message.body.content}
              {streaming && <span className="agent-cursor" />}
            </div>
          )}
        </div>
      );
    }

    case 'fold_code': {
      return <CodeFold key={message.id} message={message} settingMode={resolveDisplayMode('fold_code')} nested={nested} />;
    }

    case 'fold_markdown': {
      const isMcpTool = message.label === MCP_TOOL_CARD_LABEL;
      return (
        <div className="agent-msg agent-msg-fold">
          <FoldHeader
            label={message.label}
            subtitle={message.subtitle}
            isExpanded={isExpanded}
            summary={summary}
            tabIndex={isMcpTool ? -1 : undefined}
            onToggle={toggle}
          />
          {hasError && (
            <div className="fold-error-banner">{message.errorMessage}</div>
          )}
          {isExpanded && !summary && message.body && (
            <div className="fold-body fold-body-markdown">
              {isMcpTool
                ? <McpToolMarkdown content={message.body.content} />
                : <MessageMarkdown content={message.body.content} codeControls={!isConsultationFoldLabel(message.label)} />}
            </div>
          )}
        </div>
      );
    }

    case 'fold_diff': {
      return (
        <div className="agent-msg agent-msg-fold">
          <FoldHeader
            label={message.label}
            subtitle={message.subtitle}
            isExpanded={isExpanded}
            summary={summary}
            onToggle={toggle}
          />
          {hasError && (
            <div className="fold-error-banner">{message.errorMessage}</div>
          )}
          {isExpanded && message.body?.diff && <DiffBody diff={message.body.diff} />}
        </div>
      );
    }

    case 'user': {
      return (
        <div className="agent-msg agent-msg-user">
          <UserMessageContent {...message} previewImages />
        </div>
      );
    }

    default: {
      // Exhaustiveness — new variants without a case here error at compile time.
      const _exhaustive: never = message;
      void _exhaustive;
      return null;
    }
  }
}, (prev, next) => {
  if (prev.message !== next.message || prev.replyImageTabId !== next.replyImageTabId) return false;
  if (prev.nested === next.nested) return true;
  // Timeline rebuilding allocates new arrays while preserving unchanged messages.
  return prev.nested !== undefined && next.nested !== undefined
    && prev.nested.length === next.nested.length
    && prev.nested.every((child, index) => child === next.nested?.[index]);
});
