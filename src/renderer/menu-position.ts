/** Keep a fixed-position menu within the viewport, with room around its edges. */
export function clampMenuPosition(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  viewW: number,
  viewH: number,
  margin = 8,
): { left: number; top: number } {
  return {
    left: Math.max(margin, Math.min(x, viewW - menuW - margin)),
    top: Math.max(margin, Math.min(y, viewH - menuH - margin)),
  };
}
