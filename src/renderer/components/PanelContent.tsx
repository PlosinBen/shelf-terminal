import type { ComponentPropsWithRef, ComponentPropsWithoutRef, ReactNode } from 'react';

function classes(base: string, className?: string) {
  return className ? `${base} ${className}` : base;
}

export function PanelEmptyState({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div className={classes('panel-empty-state', className)} {...props} />;
}

export function PanelActionBar({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div className={classes('panel-action-bar', className)} {...props} />;
}

export function PanelButton({ className, variant = 'default', size = 'compact', type = 'button', ...props }: ComponentPropsWithRef<'button'> & {
  variant?: 'default' | 'primary' | 'secondary' | 'danger' | 'icon' | 'selection';
  size?: 'standard' | 'compact';
}) {
  return <button className={classes('panel-button', className)} data-variant={variant} data-size={size} type={type} {...props} />;
}

export function PanelFilterBar({ as: Element = 'div', className, ...props }: ComponentPropsWithoutRef<'div'> & {
  as?: 'div' | 'nav';
}) {
  return <Element className={classes('panel-filter-bar', className)} {...props} />;
}

export function PanelList({ className, ...props }: ComponentPropsWithoutRef<'ul'>) {
  return <ul className={classes('panel-list', className)} {...props} />;
}

type RowButton = Omit<ComponentPropsWithRef<'button'>, 'children' | 'type'>;

export function PanelListRow({ title, subtitle, meta, actions, className, button }: {
  title: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
  button?: RowButton;
}) {
  const content = <>
    <span className="panel-row-copy">
      <span className="panel-row-title">{title}</span>
      {subtitle != null && <span className="panel-row-subtitle">{subtitle}</span>}
    </span>
    {meta != null && <span className="panel-row-meta">{meta}</span>}
  </>;

  if (button && !actions) {
    return <button {...button} type="button" className={classes(classes('panel-row', className), button.className)}>{content}</button>;
  }

  return <div className={classes('panel-row', className)}>
    {button
      ? <button {...button} type="button" className={classes('panel-row-main', button.className)}>{content}</button>
      : content}
    {actions && <span className="panel-row-actions">{actions}</span>}
  </div>;
}

export function StatusBadge({ className, tone = 'neutral', ...props }: ComponentPropsWithoutRef<'span'> & {
  tone?: 'neutral' | 'accent' | 'warning' | 'danger' | 'success';
}) {
  return <span className={classes('panel-status-badge', className)} data-tone={tone} {...props} />;
}
