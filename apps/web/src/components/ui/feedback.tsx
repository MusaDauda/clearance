import * as React from 'react';
import { cn } from '@/lib/utils';

type AlertVariant = 'info' | 'success' | 'warning' | 'error';

const ALERT_CLASSES: Record<AlertVariant, string> = {
  info: 'border-info-border bg-info text-info-foreground',
  success: 'border-success-border bg-success text-success-foreground',
  warning: 'border-warning-border bg-warning text-warning-foreground',
  error: 'border-critical-border bg-critical-bg text-critical-fg',
};

export function Alert({
  variant = 'info',
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { variant?: AlertVariant }) {
  return (
    <div
      role="alert"
      data-slot="alert"
      className={cn('flex flex-col gap-1 rounded-[2px] border px-4 py-3 text-xs', ALERT_CLASSES[variant], className)}
      {...props}
    />
  );
}

export function AlertTitle({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p data-slot="alert-title" className={cn('font-semibold leading-5', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p data-slot="alert-description" className={cn('leading-relaxed', className)} {...props} />;
}

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn('animate-pulse rounded-[2px] bg-secondary', className)}
      {...props}
    />
  );
}

export function Empty({
  icon,
  title,
  description,
  actions,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <div
      data-slot="empty"
      className="flex flex-col items-center justify-center gap-3 rounded-[2px] border border-dashed border-border-strong bg-card px-6 py-14 text-center"
    >
      {icon && (
        <div className="flex h-10 w-10 items-center justify-center rounded-[2px] border border-border bg-secondary text-muted-foreground">
          {icon}
        </div>
      )}
      <div className="max-w-md space-y-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {actions && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}

export function Kbd({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-5 items-center rounded-[2px] border border-border bg-secondary px-1.5 font-mono text-[10px] font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function SegmentedControl<T extends string>({
  items,
  value,
  onValueChange,
  ariaLabel,
}: {
  items: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onValueChange: (val: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slot="segmented-control"
      className="inline-flex flex-wrap gap-1 rounded-[2px] border border-border bg-secondary p-0.5"
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onValueChange(item.value)}
            className={cn(
              'cursor-pointer rounded-[2px] px-3 py-1.5 text-xs font-medium',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-primary text-primary-foreground border border-primary'
                : 'text-muted-foreground hover:text-foreground border border-transparent',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
