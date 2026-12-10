export const STARTUP_CONSOLE_SIGNAL_LIMIT = 5;
const STARTUP_CONSOLE_MESSAGE_LIMIT = 160;

const preloadErrorNames = new Set([
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
]);

export function summarizeStartupConsoleMessage(message: string): string {
  const [firstLine] = message.split(/\r\n|[\r\n\u2028\u2029]/, 1);
  // Redact the whole line when a path or URL may contain spaces.
  if (/[\\/]|%2f|%5c|\b[a-z][a-z\d+.-]*:[^\s]/i.test(firstLine)) return '[redacted]';
  if (firstLine.length === message.length && firstLine.length <= STARTUP_CONSOLE_MESSAGE_LIMIT) return firstLine;
  return firstLine.slice(0, STARTUP_CONSOLE_MESSAGE_LIMIT - 1) + '…';
}

export function summarizeStartupPreloadError(error: Error): { name: string } {
  return { name: preloadErrorNames.has(error.name) ? error.name : 'unknown' };
}
