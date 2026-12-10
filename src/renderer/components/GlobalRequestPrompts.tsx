import { GLOBAL_REQUEST_SURFACE_CLASS } from '@shared/shelf-modal';
import { useShelfModalBlocked } from './ShelfModalSurface';
import { useStore } from '../store';
import { BrowserOpenPrompt, useBrowserOpenQueue } from './BrowserOpenPrompt';
import { WebPermissionPrompt, useWebPermissionQueue } from './WebPermissionPrompt';
import { ExternalUrlIntentPrompt } from './ExternalUrlIntentPrompt';

export function GlobalRequestPrompts() {
  const { externalUrlIntents } = useStore();
  const browser = useBrowserOpenQueue();
  const fetch = useWebPermissionQueue();
  const blocked = useShelfModalBlocked(GLOBAL_REQUEST_SURFACE_CLASS);
  if (blocked) return null;
  // Preserve the precedence of the original overlapping Shell overlays.
  if (externalUrlIntents[0]) return <ExternalUrlIntentPrompt current={externalUrlIntents[0]} />;
  if (browser.current) return <BrowserOpenPrompt current={browser.current} resolve={browser.resolve} />;
  if (fetch.current) return <WebPermissionPrompt current={fetch.current} resolve={fetch.resolve} />;
  return null;
}
