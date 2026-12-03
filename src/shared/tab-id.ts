/**
 * Keep the complete renderer tab id in logs so every label remains exact and
 * grep-able across renderer and native window moves. See
 * agent-observability#3.
 */
export function formatTabLogId(tabId: string): string {
  return tabId;
}
