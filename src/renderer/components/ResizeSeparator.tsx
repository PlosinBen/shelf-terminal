import type { MouseEventHandler } from 'react';
import { workspaceControl } from '../utils/workspace-controls';

interface Props {
  className: string;
  label: string;
  width: number;
  min: number;
  max: number;
  growToward: 'left' | 'right';
  onResize: (width: number) => void;
  onMouseDown: MouseEventHandler<HTMLDivElement>;
}

const RESIZE_STEP = 16;

export function ResizeSeparator({ className, label, width, min, max, growToward, onResize, onMouseDown }: Props) {
  return (
    <div {...workspaceControl} className={className} role="separator" tabIndex={-1}
      aria-label={label} aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      title={label} onMouseDown={onMouseDown}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        let next: number;
        switch (event.key) {
          case 'Home': next = min; break;
          case 'End': next = max; break;
          case 'ArrowLeft': next = width + (growToward === 'left' ? RESIZE_STEP : -RESIZE_STEP); break;
          case 'ArrowRight': next = width + (growToward === 'right' ? RESIZE_STEP : -RESIZE_STEP); break;
          default: return;
        }
        event.preventDefault();
        onResize(Math.max(min, Math.min(max, next)));
      }} />
  );
}
