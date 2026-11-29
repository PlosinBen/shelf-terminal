import { isInteractiveOnlyProvider } from '@shared/agent-providers';
import { ANTIGRAVITY } from '@shared/antigravity';

/** `interactive` is issued by the renderer IPC entry, never by input.source. */
export function assertProviderInput(provider: string, interactive: boolean | undefined): void {
  if (isInteractiveOnlyProvider(provider) && !interactive) throw new Error(ANTIGRAVITY.inputError);
}
