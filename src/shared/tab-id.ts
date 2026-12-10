/**
 * Keep the complete renderer tab id in logs so every label remains exact and
 * grep-able across the renderer and Main process. See
 * agent-observability#3.
 */
export function formatTabLogId(tabId: string): string {
  return tabId;
}
