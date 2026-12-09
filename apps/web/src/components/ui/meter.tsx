import { Meter as BaseMeter } from '@base-ui/react/meter';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import { cn } from '@/lib/utils';

export function Meter({ className, children, ...props }: BaseMeter.Root.Props) {
  return (
    <BaseMeter.Root data-slot="meter" className={cn('flex flex-col gap-1.5', className)} {...props}>
      {children ?? (
        <MeterTrack>
          <MeterIndicator />
        </MeterTrack>
      )}
    </BaseMeter.Root>
  );
}

export function MeterLabel({ className, ...props }: BaseMeter.Label.Props) {
  return (
    <BaseMeter.Label
      data-slot="meter-label"
      className={cn('text-xs font-medium text-muted-foreground', className)}
      {...props}
    />
  );
}

export function MeterValue({ className, ...props }: BaseMeter.Value.Props) {
  return (
    <BaseMeter.Value
      data-slot="meter-value"
      className={cn('font-mono-tabular text-xs font-medium text-foreground', className)}
      {...props}
    />
  );
}

export function MeterTrack({ className, ...props }: BaseMeter.Track.Props) {
  return (
    <BaseMeter.Track
      data-slot="meter-track"
      className={cn('h-1 w-full overflow-hidden rounded-none bg-secondary border border-border', className)}
      {...props}
    />
  );
}

export function MeterIndicator({ className, ...props }: BaseMeter.Indicator.Props) {
  return (
    <BaseMeter.Indicator
      data-slot="meter-indicator"
      className={cn('h-full bg-foreground transition-[width] duration-300', className)}
      {...props}
    />
  );
}

export function Progress({ className, value, ...props }: BaseProgress.Root.Props) {
  return (
    <BaseProgress.Root value={value} data-slot="progress" className={cn('w-full', className)} {...props}>
      <BaseProgress.Track className="h-1 w-full overflow-hidden rounded-none bg-secondary border border-border">
        <BaseProgress.Indicator className="h-full bg-foreground transition-[width] duration-300" />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}
