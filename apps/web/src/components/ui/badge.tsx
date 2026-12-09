import * as React from 'react';
import { cn } from '@/lib/utils';

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'info' | 'destructive';

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  default: 'bg-primary text-primary-foreground border-primary',
  secondary: 'bg-secondary text-secondary-foreground border-border',
  outline: 'bg-transparent text-foreground border-border-strong',
  success: 'bg-success text-success-foreground border-success-border',
  warning: 'bg-warning text-warning-foreground border-warning-border',
  info: 'bg-info text-info-foreground border-info-border',
  destructive: 'bg-critical-bg text-critical-fg border-critical-border',
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = 'secondary', ...props }, ref) => (
    <span
      ref={ref}
      data-slot="badge"
      className={cn(
        'inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        BADGE_CLASSES[variant],
        className,
      )}
      {...props}
    />
  ),
);
Badge.displayName = 'Badge';
