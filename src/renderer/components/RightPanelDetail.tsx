import { useContext, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { dismissOnEscape, moveMenuFocus } from '../utils/renderer-overlay';
import { PanelActionBar } from './PanelContent';
import { RightPanelHeaderContext, RightPanelIconButton } from './RightPanel';
import { InfoIcon } from './icons';
import { showNavigationArrival } from '../work-note-navigation';

export function RightPanelDetail({ title, identity, metadata, metadataPopover, subtitle, children, actions, actionFeedback, editing, inert, arrival }: {
  title: string;
  identity?: string;
  metadata: ReactNode;
  metadataPopover?: Pick<ComponentProps<typeof DetailPopover>, 'alignToPanelEnd' | 'focusPopover'>;
  subtitle?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  actionFeedback?: ReactNode;
  editing?: boolean;
  inert?: boolean;
  arrival?: { changed: boolean };
}) {
  const header = useContext(RightPanelHeaderContext);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!arrival || !viewport) return;
    (heading.current ?? viewport).focus({ preventScroll: true });
    showNavigationArrival(viewport.closest('.right-panel'), viewport, arrival.changed);
  }, [arrival]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const target = heading.current;
    if (!viewport || !target || editing) return;
    viewport.scrollTop = 0;
    const update = () => setCompact(target.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().top);
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(target);
    viewport.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', update);
    };
  }, [editing]);

  const shortTitle = identity ?? title;
  return <>
    {header && createPortal(<>
      {!editing && compact && <button type="button" className="right-detail-compact right-panel-title"
        title={shortTitle} aria-label={`Back to top: ${shortTitle}`} onClick={() => {
          scroll.current?.scrollTo(0, 0);
          heading.current?.focus();
        }}>{shortTitle}</button>}
      <DetailPopover label="Details" icon={InfoIcon} {...metadataPopover}>{metadata}</DetailPopover>
    </>, header)}
    <div ref={scroll} inert={inert} tabIndex={editing ? -1 : 0}
      className={`right-detail-scroll${editing ? ' right-detail-editor' : ''}`}>
      {!editing && <div className="right-detail-heading">
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        {subtitle && <div className="right-detail-subtitle">{subtitle}</div>}
      </div>}
      {children}
    </div>
    {actionFeedback}
    {actions && <PanelActionBar inert={inert} className="right-detail-actions">{actions}</PanelActionBar>}
  </>;
}

export function DetailPopover({ label, icon, children, trigger, alignToPanelEnd, focusPopover, focusFirst }: {
  label: string;
  icon?: typeof InfoIcon;
  children: ReactNode | ((close: () => void) => ReactNode);
  trigger?: ReactNode;
  alignToPanelEnd?: boolean;
  focusPopover?: boolean;
  focusFirst?: boolean;
}) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    popup.current?.hidePopover();
    button.current?.focus({ preventScroll: true });
  };
  return <>
    {icon
      ? <RightPanelIconButton label={label} ref={button} icon={icon} popoverTarget={id} />
      : <button type="button" className="right-detail-picker" aria-label={label} ref={button} popoverTarget={id}>{trigger}</button>}
    <div ref={popup} id={id} className="right-detail-popover" popover="auto" role="dialog" aria-label={label}
      tabIndex={focusPopover ? 0 : undefined}
      onToggle={event => {
        if (focusFirst && event.newState === 'open') {
          event.currentTarget.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        }
      }}
      onBeforeToggle={event => {
        if (event.newState !== 'open' || !button.current) return;
        if (focusPopover) event.currentTarget.autofocus = true;
        const bounds = button.current.getBoundingClientRect();
        const style = event.currentTarget.style;
        const panel = button.current.closest('.right-panel')?.getBoundingClientRect();
        if (trigger && !panel) {
          const margin = 8;
          const gap = 4;
          const below = innerHeight - bounds.bottom;
          const above = below < 140 && bounds.top > below;
          const width = Math.max(0, Math.min(240, innerWidth - 2 * margin));
          style.width = `${width}px`;
          style.minWidth = '0';
          style.left = `${Math.max(margin, Math.min(bounds.left, innerWidth - width - margin))}px`;
          style.top = above ? 'auto' : `${bounds.bottom + gap}px`;
          style.bottom = above ? `${innerHeight - bounds.top + gap}px` : 'auto';
          style.maxHeight = `min(52vh, 320px, ${Math.max(0, (above ? bounds.top : below) - margin - gap)}px)`;
          return;
        }
        const rightEdge = alignToPanelEnd && panel ? panel.right - 8 : bounds.right;
        const rightInset = Math.max(8, innerWidth - rightEdge);
        const availableWidth = panel && !trigger
          ? innerWidth - rightInset - panel.left - 8
          : (panel?.width ?? innerWidth) - 16;
        style.maxWidth = `${Math.min(280, availableWidth)}px`;
        style.left = trigger ? `${Math.max(8, Math.min(bounds.left, (panel?.left ?? 0) + 16))}px` : 'auto';
        style.right = trigger ? 'auto' : `${rightInset}px`;
        const above = button.current.closest('.right-detail-actions') || innerHeight - bounds.bottom < 140;
        if (above) {
          style.bottom = `${innerHeight - bounds.top + 4}px`;
          style.top = 'auto';
        } else {
          style.top = `${bounds.bottom + 4}px`;
          style.bottom = 'auto';
        }
        style.maxHeight = `min(52vh, 320px, ${Math.max(0, (above ? bounds.top : innerHeight - bounds.bottom) - 12)}px)`;
      }}
      onKeyDown={event => {
        if (event.key === 'Tab') event.stopPropagation();
        dismissOnEscape(event, close);
        moveMenuFocus(event);
      }}>
      {typeof children === 'function' ? children(close) : children}
    </div>
  </>;
}
