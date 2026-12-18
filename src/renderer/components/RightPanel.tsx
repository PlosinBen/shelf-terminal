import { ResizeSeparator } from './ResizeSeparator';
import { CloseIcon } from './icons';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  createContext,
  type ComponentPropsWithoutRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from 'react';

export const RightPanelHeaderContext = createContext<HTMLDivElement | null>(null);

const RIGHT_PANEL_WIDTH = {
  min: 280,
  max: 700,
  initial: 400,
} as const;

type RightPanelIconButtonProps = Pick<ComponentPropsWithoutRef<'button'>,
  'disabled' | 'onClick' | 'aria-busy' | 'aria-pressed' | 'aria-describedby' | 'popoverTarget'> & {
  label: string;
  icon: typeof CloseIcon;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
  back?: boolean;
};

export function RightPanelIconButton({ label, icon: Icon, className, ref, back, ...props }: RightPanelIconButtonProps) {
  return <span className={back ? 'right-panel-action right-panel-back' : 'right-panel-action'}>
    <button {...props} type="button" ref={ref} className={['right-panel-icon', className].filter(Boolean).join(' ')} aria-label={label}>
      <Icon size={16} />
    </button>
    <span className="right-panel-tooltip" role="tooltip">{label}</span>
  </span>;
}

type RightPanelProps = Omit<ComponentPropsWithoutRef<'aside'>, 'style' | 'children'> & {
  header: ReactNode;
  headerTrailing?: ReactNode;
  children: ReactNode;
  'aria-label': string;
  onRequestClose: () => void;
  closeButtonRef?: Ref<HTMLButtonElement>;
};

function clampWidth(width: number): number {
  return Math.min(RIGHT_PANEL_WIDTH.max, Math.max(RIGHT_PANEL_WIDTH.min, width));
}

export function RightPanel({
  header,
  headerTrailing,
  children,
  className,
  onKeyDown,
  onRequestClose,
  closeButtonRef,
  ...rest
}: RightPanelProps) {
  const [width, setWidth] = useState<number>(RIGHT_PANEL_WIDTH.initial);
  const [headerElement, setHeaderElement] = useState<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const endDrag = useCallback(() => {
    dragCleanupRef.current?.();
  }, []);

  useEffect(() => endDrag, [endDrag]);

  const onDragStart = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !panelRef.current) return;
    event.preventDefault();
    endDrag();

    const startX = event.clientX;
    const startWidth = panelRef.current.getBoundingClientRect().width;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    let cleanedUp = false;

    const onMove = (moveEvent: MouseEvent) => {
      const delta = startX - moveEvent.clientX;
      const nextWidth = clampWidth(startWidth + delta);
      if (delta === 0 || (startWidth < width && nextWidth >= startWidth)) {
        setWidth(width);
        return;
      }
      setWidth(nextWidth);
    };

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
    dragCleanupRef.current = cleanup;
  }, [endDrag, width]);

  const rootClassName = ['right-panel', className].filter(Boolean).join(' ');
  const closeLabel = `Close ${rest['aria-label']}`;

  return (
    <aside {...rest} ref={panelRef} className={rootClassName} style={{ width }} onKeyDown={event => {
      if (event.key === 'Tab' && event.currentTarget.querySelector('.right-detail-scroll') &&
          !(event.target instanceof Element && event.target.matches('input, select, textarea') &&
            event.target.closest('[data-tab-fields]'))) event.stopPropagation();
      onKeyDown?.(event);
    }}>
      <ResizeSeparator className="right-panel-resize-handle" onMouseDown={onDragStart}
        label={`Resize ${rest['aria-label']}`} width={width} min={RIGHT_PANEL_WIDTH.min} max={RIGHT_PANEL_WIDTH.max}
        growToward="left" onResize={next => {
          endDrag();
          setWidth(next);
        }} />
      <div className="right-panel-header">
        <div className="right-panel-header-content">
          {header}
          <div className="right-detail-header-slot" ref={setHeaderElement} />
          {headerTrailing}
        </div>
        <RightPanelIconButton ref={closeButtonRef} className="notes-close" label={closeLabel}
          icon={CloseIcon} onClick={onRequestClose} />
      </div>
      <RightPanelHeaderContext value={headerElement}>{children}</RightPanelHeaderContext>
    </aside>
  );
}
