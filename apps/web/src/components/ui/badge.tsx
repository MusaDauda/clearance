import * as React from 'react';
import { cn } from '@/lib/utils';

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'info' | 'destructive';

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  default: 'bg-primary text-primary-foreground border-transparent',
  secondary: 'bg-secondary text-secondary-foreground border-border',
  outline: 'bg-transparent text-foreground border-border',
  success: 'bg-success text-success-foreground border-success-foreground/20',
  warning: 'bg-warning text-warning-foreground border-warning-foreground/20',
  info: 'bg-info text-info-foreground border-info-foreground/20',
  destructive: 'bg-destructive/15 text-red-700 dark:text-red-300 border-destructive/35',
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
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        BADGE_CLASSES[variant],
        className,
      )}
      {...props}
    />
  ),
);
Badge.displayName = 'Badge';
