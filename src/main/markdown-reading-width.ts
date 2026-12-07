import type { WebContents } from 'electron';

export const markdownReadingStyle = `
  html {
    color-scheme: light;
    background: #fff;
    color: #202020;
    --reading-width: min(var(--requested-reading-width, 52rem), 100% - 24px);
  }
  body { margin: 0; font: 1rem/1.5 system-ui; }
  main { width: var(--reading-width); margin: 2rem auto; overflow-wrap: anywhere; }
  pre { background: #8882; padding: 1rem; overflow: auto; overflow-wrap: normal; }
  img { max-width: 100%; }
  table { width: 100%; table-layout: fixed; border-collapse: collapse; }
  th, td { padding: .25rem .375rem; border: 1px solid #ddd; vertical-align: top; }
  .reading-width-handle {
    position: fixed;
    top: 50%;
    transform: translateY(-50%);
    width: 12px;
    height: 42px;
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
  }
  .reading-width-handle[data-side="left"] { right: calc((100% + var(--reading-width)) / 2); }
  .reading-width-handle[data-side="right"] { left: calc((100% + var(--reading-width)) / 2); }
  .reading-width-handle::after {
    content: '';
    position: absolute;
    inset: 5px auto 5px 5px;
    width: 2px;
    border-radius: 1px;
    background: #e9e9e9;
  }
  .reading-width-handle:hover::after, .reading-width-handle:active::after { background: #b8b8b8; }
  html.reading-width-dragging, html.reading-width-dragging * { cursor: ew-resize !important; }
`;

// Serialized as self-contained Shelf code. The document's CSP stays script-src 'none'.
function installControls(expectedUrl: string) {
  if (location.href !== expectedUrl) return;
  const main = document.querySelector('body > main');
  if (!main) return;
  const root = document.documentElement;
  const reset = () => root.style.removeProperty('--requested-reading-width');

  for (const side of ['left', 'right']) {
    const direction = side === 'left' ? -1 : 1;
    const handle = document.createElement('div');
    handle.className = 'reading-width-handle';
    handle.dataset.side = side;
    handle.setAttribute('aria-hidden', 'true');
    document.body.append(handle);
    let drag: { id: number; x: number; width: number } | undefined;
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, width: main.getBoundingClientRect().width };
      root.classList.add('reading-width-dragging');
    });
    handle.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      // Derive every move from the initial width so layout updates cannot
      // change the pointer baseline. CSS also caps the width on window resize.
      const maxWidth = root.clientWidth - 24;
      const minWidth = Math.min(maxWidth, 12 * parseFloat(getComputedStyle(root).fontSize));
      const width = drag.width + 2 * direction * (event.clientX - drag.x);
      root.style.setProperty('--requested-reading-width', `${Math.max(minWidth, Math.min(maxWidth, width))}px`);
    });
    handle.addEventListener('lostpointercapture', () => {
      drag = undefined;
      root.classList.remove('reading-width-dragging');
    });
    handle.addEventListener('dblclick', reset);
  }
  // Tab visibility leaves this document alive. Navigating away resets any
  // document Chromium preserves for back/forward navigation.
  window.addEventListener('pagehide', reset);
}

export function installMarkdownReadingWidth(contents: WebContents, url: string): Promise<unknown> {
  return contents.executeJavaScriptInIsolatedWorld(1001, [{
    code: `(${installControls.toString()})(${JSON.stringify(url)})`,
  }]);
}
