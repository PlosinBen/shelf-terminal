import { composerDrafts, emptyComposerDraft, updateComposerDraft } from '../../project-window-state';
import { selectSkillCommand, reconcileSkillCommandSelection } from '../../agentTabStore';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentAttachment, Connection } from '@shared/types';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { CODEX_PROVIDER, COPILOT_PROVIDER } from '@shared/agent-providers';
import { parseSlashPrefix } from '@shared/slash-prefix';
import { useStore, setChatStage } from '../../store';
import {
  clearPendingSends,
  enqueuePendingSend,
  peekAgentTab,
  setLocalPicker as setLocalPickerStore,
  useAgentTab,
  type AgentTabState,
} from '../../agentTabStore';
import { emitAgent } from '../../events';
import { useAttachmentPaste } from '../../hooks/useAttachmentPaste';
import { backendAttachments, historyImagePreviews, type PendingImageAttachment } from '../../utils/agent-send-attachments';
import { isSlashCommandEnabled, OPTIONED_SLASHES, slashCommandKey, useSlashCommands, type SlashCommand } from './slash-commands';
import { CONFIG_CONTROL as CC } from '@shared/agent-config-control';
import { SlashMenu } from './SlashMenu';
import { AttachmentChips } from './AttachmentChips';
import { getDelegations, useDelegations } from '../../delegationStore';
import { isAgentConnectionDead } from '../../store-projects';
import { hasRendererOverlay } from '../../utils/renderer-overlay';
import { isAgentSendBlockedByConnection, isAutomaticStopRecovery } from '../../agent-connection-recovery';
import { FileMentionMenu } from './FileMentionMenu';
import { useFileMentions } from './use-file-mentions';
import { agentShellCommand } from '@shared/agent-shell';

function isBusy(tab: AgentTabState | undefined): boolean {
  return !!tab && (tab.isExecutionActive || tab.pendingSends.length > 0);
}

function isDelegationLocked(tabId: string, entries: ReturnType<typeof getDelegations>['entries']): boolean {
  const delegation = entries.find(entry => !entry.autopilot?.ended && entry.spike.tabId === tabId);
  return !!delegation && !delegation.intervening;
}

function getSendEligibility(
  tab: AgentTabState | undefined,
  { draftReady, delegationLocked, connectionDead }: {
    draftReady: boolean;
    delegationLocked: boolean;
    connectionDead: boolean;
  },
): 'send' | 'preparing' | 'disabled' {
  if (!draftReady || delegationLocked || connectionDead || tab?.authRequired) return 'disabled';
  if (isAutomaticStopRecovery(tab)) return 'preparing';
  if (tab?.initStatus === 'ready' && !tab.recoveringConnection) return 'send';
  return 'disabled';
}

function imageExtFromMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    default:
      return 'png';
  }
}

async function stageImagesForSend(
  dataUrls: string[],
  connection: Connection,
  cwd: string,
): Promise<PendingImageAttachment[]> {
  const staged: PendingImageAttachment[] = [];
  const failures: string[] = [];
  const cwdPrefix = cwd.replace(/\/+$/, '') + '/';

  for (const [i, dataUrl] of dataUrls.entries()) {
    try {
      const response = await fetch(dataUrl);
      const buffer = await response.arrayBuffer();
      const mimeType = response.headers.get('content-type') || /^data:([^;]+);base64,/i.exec(dataUrl)?.[1] || 'image/png';
      const name = `note-image-${i + 1}.${imageExtFromMime(mimeType)}`;
      const result = await window.shelfApi.connector.uploadFile(connection, cwd, name, buffer);
      if (!result.ok) {
        failures.push(`${name}: ${result.reason}`);
        continue;
      }
      const displayPath = result.remotePath.startsWith(cwdPrefix)
        ? result.remotePath.slice(cwdPrefix.length)
        : result.remotePath;
      staged.push({
        previewUrl: dataUrl,
        attachment: {
          kind: 'image',
          path: result.remotePath,
          displayPath,
          name,
          mimeType,
          size: buffer.byteLength,
        },
      });
    } catch (err: any) {
      failures.push(`image ${i + 1}: ${err?.message ?? String(err)}`);
    }
  }

  if (failures.length > 0) {
    void window.shelfApi.dialog.warn('Upload failed', failures.join('\n'));
  }
  return staged;
}

interface Props {
  tabId: string;
  projectId: string;
  cwd: string;
  connection: Connection;
  visible: boolean;
  /** Container ref used as the drop target / paste host for attachments.
   *  AgentView passes its rootRef so paste anywhere in the agent area
   *  is captured. */
  rootRef: React.RefObject<HTMLDivElement | null>;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  composing: React.RefObject<boolean>;
}

/**
 * Input area for an agent tab: textarea + slash menu + attachment
 * chips + ESC-twice-to-stop. Owns its UI-mediator state (input value,
 * slash menu open/filter/selection, pending files/images, ESC pending
 * flag) — none of which other components read. Domain reads come from
 * agentTabStore via useAgentTab.
 *
 * Outbound: every submission EAGER-sends 'agent:send' immediately with a
 * factory-created `msgId` projected as `clientMsgId` (no client-side queueing / execution-boundary
 * guessing — agent-server owns the queue). The submission also records an
 * optimistic pending chip (enqueuePendingSend); the server's queue snapshot
 * promotes it into the timeline when its execution runs. Config slashes: with-arg
 * (/model X) falls through to agent:send (provider's slash handler); no-arg
 * (/model) opens the renderer-local picker via setLocalPicker (DecisionPanel
 * renders it and emits the config-edit execution on select).
 */
export function InputZone({ tabId, projectId, cwd, connection, visible, rootRef, inputRef, composing }: Props) {
  const delegationLocked = isDelegationLocked(tabId, useDelegations().entries);
  const tab = useAgentTab(tabId);
  const hidden = !!tab?.authRequired;
  const { settings, chatStage, connectionHealth } = useStore();

  // "Busy" = a execution is running OR sends are still queued. Used for ESC-to-stop
  // and the streaming→idle reset so ESC keeps working across the brief inter-execution
  // idle gap while the server drains the queue.
  const busy = isBusy(tab);
  const initStatus = tab?.initStatus ?? 'starting';
  const initReady = initStatus === 'ready';
  // Copilot ACP and Codex app-server can keep provider-side work alive after the
  // display correctly returns to idle. Keep double-Esc available so their
  // backends can force-close the provider process when no active turn remains.
  const connectionDead = connectionHealth[tabId]?.state === 'dead';
  const connectionBlocked = !!tab?.recoveringConnection || connectionDead;
  const preparingConnection = isAutomaticStopRecovery(tab) && !connectionDead;
  const stopEligible = visible && initReady && !hidden && !connectionBlocked
    && (busy || tab?.provider === COPILOT_PROVIDER || tab?.provider === CODEX_PROVIDER);
  const capabilities = tab?.capabilities ?? null;
  // store.actual* reads stay — they're used for the vision-capability
  // check (matches model in capabilities.models list) and as the
  // current value in localPicker selection. Input never replays prefs.
  const statusModel = tab?.actualModel ?? null;

  const [{ input, files: pendingFiles, images: pendingImages }, setDraft] = useState(() => composerDrafts.get(tabId) ?? emptyComposerDraft);
  const setInput = useCallback((next: React.SetStateAction<string>) => {
    setDraft(updateComposerDraft(tabId, 'input', next));
  }, [tabId]);
  const setPendingFiles = useCallback((next: React.SetStateAction<AgentAttachment[]>) => {
    setDraft(updateComposerDraft(tabId, 'files', next));
  }, [tabId]);
  const setPendingImages = useCallback((next: React.SetStateAction<PendingImageAttachment[]>) => {
    setDraft(updateComposerDraft(tabId, 'images', next));
  }, [tabId]);
  const [runningShell, setRunningShell] = useState(false);
  const shellRunning = useRef(false);
  const shellDraft = agentShellCommand(input) !== null;
  useEffect(() => reconcileSkillCommandSelection(tabId, input), [tabId, input]);
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const [highlightedSlashKey, setHighlightedSlashKey] = useState<string | null>(null);
  const [stagingImages, setStagingImages] = useState(false);
  const [escPending, setEscPending] = useState(false);
  const [showPreparingNotice, setShowPreparingNotice] = useState(false);
  const armedEscape = useRef<KeyboardEvent | null>(null);
  const escTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mention = useFileMentions(tabId, input, visible && initReady && !hidden && !connectionBlocked && !delegationLocked && !shellDraft, inputRef, setInput);

  const clearEscPending = useCallback(() => {
    armedEscape.current = null;
    setEscPending(false);
    if (escTimerRef.current) {
      clearTimeout(escTimerRef.current);
      escTimerRef.current = null;
    }
  }, []);

  // Focus on visible — tab switch / project switch / app launch.
  // rAF defers past the layout pass so the textarea is in the visible
  // DOM (parent flipped from display:none).
  useEffect(() => {
    if (!visible || hidden) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [visible, hidden, inputRef]);

  // Attachment paste / drop. Hosted on the AgentView root so paste
  // anywhere in the chat area is captured (not just inside the
  // textarea).
  useAttachmentPaste(rootRef, {
    connection,
    cwd,
    maxUploadSizeMB: settings.maxUploadSizeMB,
    onUpload: (uploads) => {
      setPendingFiles((prev) => [
        ...prev,
        ...uploads.map((u) => ({
          kind: 'file' as const,
          path: u.remotePath,
          displayPath: u.displayPath,
          name: u.file.name,
          mimeType: u.file.type || undefined,
          size: u.file.size,
        })),
      ]);
    },
    onImages: (images) => {
      // No vision pre-gate: always accept images and let the agent report an
      // error if the model can't take them. A `vision` capability flag is hard
      // to keep accurate per model/provider, and pre-blocking on a stale/absent
      // flag wrongly drops images a capable model would accept.
      if (images.length > 0) {
        setPendingImages((prev) => [
          ...prev,
          ...images.map((image) => ({ previewUrl: image.dataUrl, attachment: image.attachment })),
        ]);
      }
    },
  }, !hidden);

  // Consume Notes' "Send to Chat" payload. Single-slot stage —
  // clearing on consumption prevents other agent tabs in the same
  // project from re-applying. Append to current input (preserve
  // typing) + append images to pendingImages.
  useEffect(() => {
    if (!visible || hidden || !chatStage) return;
    if (chatStage.projectId !== projectId) return;
    const incoming = chatStage;
    setInput((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed}\n\n${incoming.text}` : incoming.text;
    });
    if (incoming.images.length > 0) {
      setStagingImages(true);
      void stageImagesForSend(incoming.images, connection, cwd)
        .then((images) => {
          if (images.length > 0) setPendingImages((prev) => [...prev, ...images]);
        })
        .finally(() => setStagingImages(false));
    }
    setChatStage(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [visible, hidden, chatStage, projectId, connection, cwd, inputRef, setInput, setPendingImages]);

  useEffect(() => () => {
    if (escTimerRef.current) clearTimeout(escTimerRef.current);
  }, []);

  // ESC pending reset when stopping is no longer eligible. Copilot stays eligible
  // while visually idle because ACP work may outlive prompt settlement.
  useEffect(() => {
    if (stopEligible) return;
    clearEscPending();
  }, [stopEligible, clearEscPending]);

  // Textarea auto-resize. Cap at 200px so a multi-screen paste
  // doesn't push the timeline out of view.
  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 200) + 'px';
    }
  }, [input, inputRef]);

  const slashFilter = showSlashMenu ? input.slice(1).toLowerCase() : '';
  const filteredCommands = useSlashCommands(capabilities, slashFilter, tab?.skillCommandMenu?.entries);
  const highlightedIndex = filteredCommands.findIndex(command =>
    isSlashCommandEnabled(command) && slashCommandKey(command) === highlightedSlashKey);
  const exactIndex = filteredCommands.findIndex(command =>
    isSlashCommandEnabled(command) && command.name.toLowerCase() === slashFilter);
  const slashSelection = highlightedIndex >= 0 ? highlightedIndex
    : exactIndex >= 0 ? exactIndex : filteredCommands.findIndex(isSlashCommandEnabled);

  useEffect(() => {
    if (!showSlashMenu || highlightedIndex < 0) setHighlightedSlashKey(null);
  }, [showSlashMenu, highlightedIndex]);

  const highlightSlash = (command: SlashCommand) => {
    if (isSlashCommandEnabled(command)) setHighlightedSlashKey(slashCommandKey(command));
  };

  useEffect(() => {
    if (!preparingConnection) setShowPreparingNotice(false);
  }, [preparingConnection]);

  const draftReady = !!(input.trim() || pendingFiles.length || pendingImages.length) && !stagingImages;
  const sendEligibility = getSendEligibility(tab, {
    draftReady: draftReady && !runningShell,
    delegationLocked,
    connectionDead,
  });
  const showStopButton = busy && !preparingConnection;
  const runShellCommand = useCallback((text: string) => {
    if (shellRunning.current) return;
    const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: text,
      attachments: backendAttachments(pendingFiles, pendingImages) });
    if (!built.ok) {
      void window.shelfApi.dialog.warn('Cannot run shell command', built.error);
      return;
    }
    shellRunning.current = true;
    setRunningShell(true);
    setInput('');
    void window.shelfApi.agent.send(tabId, { inputMessage: built.message }).then(result => {
      if (result.ok) return;
      setInput(current => current ? `${text}\n\n${current}` : text);
      void window.shelfApi.dialog.warn('Cannot run shell command', result.error.message);
    }, (error: unknown) => {
      void window.shelfApi.dialog.warn('Shell command result unavailable', String(error));
    }).finally(() => {
      shellRunning.current = false;
      setRunningShell(false);
    });
  }, [tabId, pendingFiles, pendingImages, setInput]);

  const handleSend = useCallback(() => {
    const currentTab = peekAgentTab(tabId);
    const eligibility = getSendEligibility(currentTab, {
      draftReady: draftReady && !shellRunning.current,
      delegationLocked: isDelegationLocked(tabId, getDelegations().entries),
      connectionDead: isAgentConnectionDead(tabId),
    });
    if (eligibility === 'preparing') {
      setShowPreparingNotice(true);
      return;
    }
    if (eligibility === 'disabled') return;
    const text = input;

    if (agentShellCommand(text) !== null) {
      runShellCommand(text);
      return;
    }

    // Inline picker shortcut: `/model` / `/effort` / `/permission` without
    // args opens a renderer-side picker (options come from capabilities,
    // no backend round-trip needed). With-args (e.g. `/model claude-sonnet`)
    // falls through to agent.send below — provider's slash handler is the
    // single source of truth for "did the switch actually happen", emits a
    // fold_markdown reply card, and broadcasts updated capabilities. The
    // renderer persists through the project mutation boundary into canonical
    // `Project.agentViews[sessionId].prefs` (`Project` is defined by `@shared/projects`) when
    // capabilities reports the new value (see AgentView's persist effect).
    const slash = parseSlashPrefix(text.trim());
    const pickerKey = slash && Object.hasOwn(OPTIONED_SLASHES, slash.cmd) ? OPTIONED_SLASHES[slash.cmd] : undefined;
    if (slash && pickerKey && !slash.args) {
      setInput('');
      setShowSlashMenu(false);
      const key = pickerKey === 'permissionMode' && currentTab?.capabilities?.permissionControl?.strategy === 'native'
        ? 'nativePermission' : pickerKey;
      setLocalPickerStore(tabId, { key, origin: CC.ORIGIN.SLASH, command: slash.cmd });
      return;
    }

    // Agent-bound slashes (/help /context /compact /clear) flow
    // through agent.send as normal text — provider parses + dispatches
    // internally; output arrives as fold_markdown messages.
    const files = pendingFiles;
    const uploadedImages = pendingImages;
    const images = historyImagePreviews(uploadedImages);
    const attachments = backendAttachments(files, pendingImages);
    const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: text, attachments });
    if (!built.ok) {
      console.error('Agent input creation failed', { tabId, error: built.error });
      void window.shelfApi.dialog.warn('Cannot send message', built.error);
      return;
    }
    setInput('');
    setPendingFiles([]);
    setPendingImages([]);
    setShowSlashMenu(false);

    // Eager send: project the factory message ID into the existing clientMsgId — no
    // client-side queueing or execution-boundary guessing. agent-server owns the
    // queue; it echoes the clientMsgId in the queue snapshot. The optimistic
    // pending chip (enqueuePendingSend) shows instantly; the snapshot promotes
    // it into the timeline when its execution runs. Preview images stay renderer-local
    // for history; provider-bound payload uses uploaded attachments.
    const message = built.message;
    enqueuePendingSend(tabId, message.msgId, text, images, files.length > 0 ? files : undefined, message);
    const commandSelection = currentTab?.selectedSkillCommand?.selection;
    selectSkillCommand(tabId);
    emitAgent('agent:send', {
      tabId,
      inputMessage: message,
      onNotSent: () => {
        setInput(current => current && text ? `${text}\n\n${current}` : text || current);
        setPendingFiles(current => [...files, ...current]);
        setPendingImages(current => [...uploadedImages, ...current]);
      },
      ...(commandSelection ? { commandSelection } : {}),
    });
  }, [tabId, input, pendingFiles, pendingImages, draftReady, runShellCommand, setInput, setPendingFiles, setPendingImages]);

  const handleStop = useCallback(() => {
    if (!stopEligible || isAgentSendBlockedByConnection(tabId)) return;
    const showFeedback = isBusy(peekAgentTab(tabId));
    clearEscPending();
    // Stop means "abort this execution AND drop everything I queued up
    // while it was running". The server clears its queue on stop; we clear the
    // local optimistic chips too (incl. not-yet-confirmed ones). The running
    // execution — already a timeline bubble — stays, marked interrupted by the agent.
    clearPendingSends(tabId);
    emitAgent('agent:stop', { tabId, showFeedback });
  }, [tabId, stopEligible, clearEscPending]);

  useEffect(() => {
    if (!visible || hidden) return;
    const root = rootRef.current;
    if (!root) return;
    let candidate: KeyboardEvent | null = null;

    // Record each physical press before overlays run. Only an unhandled press
    // that reaches the bubble listener can arm or complete the gesture.
    const observeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && e.repeat && !e.isComposing) return;
      if (candidate !== armedEscape.current) clearEscPending();
      candidate = null;
      if (e.defaultPrevented || e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || composing.current || !e.composedPath().includes(root) || hasRendererOverlay()) {
        clearEscPending();
        return;
      }
      candidate = e;
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e !== candidate) return;
      if (e.defaultPrevented) {
        clearEscPending();
        return;
      }
      if (showSlashMenu && filteredCommands.length > 0) {
        e.preventDefault();
        setShowSlashMenu(false);
        clearEscPending();
        return;
      }
      if (!stopEligible) return;
      e.preventDefault();
      if (armedEscape.current) {
        handleStop();
      } else {
        armedEscape.current = e;
        setEscPending(isBusy(peekAgentTab(tabId)));
        escTimerRef.current = setTimeout(clearEscPending, 1500);
      }
    };
    const handleFocus = (e: FocusEvent) => {
      if (!e.composedPath().includes(root)) clearEscPending();
    };
    window.addEventListener('keydown', observeKey, true);
    window.addEventListener('keydown', handleEscape);
    window.addEventListener('focusin', handleFocus, true);
    window.addEventListener('pointerdown', clearEscPending, true);
    window.addEventListener('compositionstart', clearEscPending, true);
    window.addEventListener('blur', clearEscPending);
    return () => {
      window.removeEventListener('keydown', observeKey, true);
      window.removeEventListener('keydown', handleEscape);
      window.removeEventListener('focusin', handleFocus, true);
      window.removeEventListener('pointerdown', clearEscPending, true);
      window.removeEventListener('compositionstart', clearEscPending, true);
      window.removeEventListener('blur', clearEscPending);
    };
  }, [tabId, visible, hidden, rootRef, composing, showSlashMenu, filteredCommands.length, stopEligible, clearEscPending, handleStop]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    // Double-Esc must be two consecutive stop gestures. Typing, paste, or an
    // IME commit after the first Esc abandons that gesture instead of leaving a
    // hidden armed state that a later Esc can accidentally complete.
    clearEscPending();
    setInput(val);
    mention.updateDraft(e.target);
    setShowSlashMenu(/^\/[a-zA-Z0-9_:-]*$/.test(val));
  };

  const handleSlashSelect = (cmd: SlashCommand, fromKeyboard = false) => {
    if (!isSlashCommandEnabled(cmd)) return;
    const completed = `/${cmd.name}`;
    const exactConfirmation = fromKeyboard && input === completed;
    // A previously bound choice stays authoritative across catalog refresh.
    const keepBinding = exactConfirmation && highlightedIndex < 0 && !!tab?.selectedSkillCommand;
    if (!keepBinding) selectSkillCommand(tabId, cmd.shelf);
    if (exactConfirmation) {
      inputRef.current?.setSelectionRange(completed.length, completed.length);
    } else {
      setInput(`${completed} `);
    }
    setShowSlashMenu(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 || composing.current) return;

    if (e.key === 'Escape' && mention.dismissible) {
      e.preventDefault();
      mention.dismiss();
      clearEscPending();
      return;
    }

    const sendKey = e.key === 'Enter' && !e.shiftKey;
    const tabKey = e.key === 'Tab';
    if ((sendKey || tabKey) && isAgentSendBlockedByConnection(tabId)) {
      if (sendKey) {
        e.preventDefault();
        if (!e.repeat) handleSend();
      }
      return;
    }

    const mentionOpen = mention.files.length > 0;
    const slashOpen = showSlashMenu && filteredCommands.length > 0;
    if (mentionOpen || slashOpen) {
      if (sendKey || (tabKey && (!mentionOpen || !e.shiftKey))) {
        e.preventDefault();
        if (e.repeat) return;
        if (mentionOpen) {
          mention.accept(mention.files[mention.selection]);
        } else {
          const command = filteredCommands[slashSelection];
          if (command) handleSlashSelect(command, true);
        }
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        if (mentionOpen) {
          mention.setSelection(Math.max(0, Math.min(mention.files.length - 1, mention.selection + step)));
          return;
        }
        for (let index = slashSelection + step; index >= 0 && index < filteredCommands.length; index += step) {
          const command = filteredCommands[index];
          if (!isSlashCommandEnabled(command)) continue;
          highlightSlash(command);
          break;
        }
        return;
      }
    }

    if (sendKey) {
      e.preventDefault();
      if (!e.repeat) handleSend();
    }
  };

  return (
    <div className="agent-input-area" style={hidden ? { display: 'none' } : undefined}>
      {tab?.skillCommandMenu?.error && <div className="agent-command-error" role="status">App commands unavailable: {tab.skillCommandMenu.error}</div>}
      <div className="agent-attachment-staging" role="status">{stagingImages ? 'Adding images from Notes…' : ''}</div>
      {runningShell && <div className="agent-attachment-staging" role="status">Running shell command…</div>}
      {mention.error && <div className="agent-command-error" role="status">File search unavailable: {mention.error}</div>}
      {mention.files.length > 0 && (
        <FileMentionMenu files={mention.files} selection={mention.selection} onSelect={mention.accept} />
      )}
      {showSlashMenu && filteredCommands.length > 0 && (
        <SlashMenu
          commands={filteredCommands}
          selection={slashSelection}
          onSelect={handleSlashSelect}
          onHover={highlightSlash}
        />
      )}
      {(pendingFiles.length > 0 || pendingImages.length > 0) && (
        <AttachmentChips
          images={pendingImages.map((image) => image.previewUrl)}
          files={pendingFiles}
          onRemoveImage={(i) => setPendingImages((prev) => prev.filter((_, j) => j !== i))}
          onRemoveFile={(path) => setPendingFiles((prev) => prev.filter((p) => p.path !== path))}
        />
      )}
      <div className="agent-input-row">
        <span className="agent-prompt">&#10095;</span>
        <div className="agent-draft">
          <textarea
            ref={inputRef}
            className="agent-textarea"
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onSelect={e => mention.trackCaret(e.currentTarget)}
            onKeyUp={e => mention.trackCaret(e.currentTarget)}
            onFocus={e => {
              mention.setFocused(true);
              mention.trackCaret(e.currentTarget);
            }}
            onBlur={() => {
              composing.current = false;
              mention.setComposing(false);
              mention.setFocused(false);
            }}
            onCompositionStart={() => {
              composing.current = true;
              mention.setComposing(true);
            }}
            onCompositionEnd={e => {
              composing.current = false;
              mention.setComposing(false);
              mention.updateDraft(e.currentTarget);
            }}
            disabled={!initReady && !tab?.recoveringConnection}
            readOnly={delegationLocked}
            placeholder={
              delegationLocked ? 'Delegation active — use Intervene to send a message' : initReady || tab?.recoveringConnection
                ? 'Ask something...'
                : initStatus === 'failed'
                  ? 'Agent unavailable — retry to reconnect'
                  : 'Starting agent…'
            }
            rows={1}
          />
          {escPending && busy && (
            <span className="agent-esc-hint" role="status">
              Press <kbd>Esc</kbd> again to stop
            </span>
          )}
        </div>
        <button
          type="button"
          className="agent-input-action"
          aria-label={showStopButton ? 'Stop' : 'Send'}
          title={showStopButton ? 'Stop' : 'Send'}
          tabIndex={-1}
          onMouseDown={event => event.preventDefault()}
          disabled={showStopButton ? !stopEligible : sendEligibility === 'disabled'}
          onClick={showStopButton ? handleStop : handleSend}
        >
          <span className={showStopButton ? 'agent-input-stop-icon' : 'agent-input-send-icon'} aria-hidden="true" />
        </button>
      </div>
      {preparingConnection && showPreparingNotice && (
        <div className="agent-attachment-staging" role="status">Preparing connection. Message not sent.</div>
      )}
    </div>
  );
}
