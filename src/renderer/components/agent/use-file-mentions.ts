import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { completeFileMention, fileMentionAt } from './file-mention';

export function useFileMentions(
  tabId: string,
  input: string,
  enabled: boolean,
  inputRef: RefObject<HTMLTextAreaElement | null>,
  setInput: (value: string) => void,
) {
  const [position, setPosition] = useState({ start: 0, end: 0 });
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState<{ input: string; start: number } | null>(null);
  const [selection, setSelection] = useState(0);
  const [result, setResult] = useState<{ key: string; files: string[]; error?: string } | null>(null);
  const nextCaret = useRef<number | null>(null);

  const mention = useMemo(() => enabled && focused && !composing
    ? fileMentionAt(input, position.start, position.end) : null, [enabled, focused, composing, input, position]);
  const active = mention && !(dismissed?.input === input && dismissed.start === mention.start) ? mention : null;
  const query = active?.query;
  const key = active ? JSON.stringify([tabId, input, active.start, active.end, active.query]) : null;

  useEffect(() => {
    if (query === undefined || key === null) return;
    let current = true;
    const timer = setTimeout(() => {
      void window.shelfApi.agent.searchMentionFiles(tabId, query).then(files => {
        if (current) setResult({ key, files });
      }, (error: unknown) => {
        if (current) setResult({ key, files: [], error: String(error) });
      });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [tabId, query, key]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    inputRef.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [input, inputRef]);

  function trackCaret(element: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end } = element;
    setPosition(previous => previous.start === start && previous.end === end ? previous : { start, end });
  }

  const files = key !== null && result?.key === key ? result.files : [];
  const error = key !== null && result?.key === key ? result.error : undefined;

  function dismiss() {
    if (active) setDismissed({ input, start: active.start });
  }

  function accept(file: string) {
    const element = inputRef.current;
    if (!active || !element) return;
    const current = fileMentionAt(element.value, element.selectionStart, element.selectionEnd);
    if (!current || element.value !== input || current.start !== active.start || current.query !== active.query) return;
    const { value, caret } = completeFileMention(input, current, file);
    setDismissed({ input: value, start: current.start });
    setPosition({ start: caret, end: caret });
    if (value === input) {
      element.setSelectionRange(caret, caret);
    } else {
      nextCaret.current = caret;
      setInput(value);
    }
  }

  return {
    dismissible: key !== null && (result?.key !== key || files.length > 0 || !!error),
    files,
    error,
    selection: Math.min(selection, Math.max(0, files.length - 1)),
    setSelection,
    trackCaret,
    dismiss,
    accept,
    setFocused,
    setComposing,
    updateDraft(element: HTMLTextAreaElement) {
      setDismissed(null);
      setSelection(0);
      trackCaret(element);
    },
  };
}
