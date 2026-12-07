import { useLayoutEffect, useRef } from 'react';

export function useCompletionMenuScroll(selection: number, matches: readonly unknown[]) {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const row = menu?.children.item(selection);
    if (!menu || !row) return;

    const revealSelection = () => {
      const top = menu.getBoundingClientRect().top + menu.clientTop;
      const bottom = top + menu.clientHeight;
      const bounds = row.getBoundingClientRect();
      // Scroll only the menu so an offscreen option cannot move the pane.
      if (bounds.top < top || bounds.height > menu.clientHeight) {
        menu.scrollTop += bounds.top - top;
      } else if (bounds.bottom > bottom) {
        menu.scrollTop += bounds.bottom - bottom;
      }
    };

    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [selection, matches]);

  return menuRef;
}
