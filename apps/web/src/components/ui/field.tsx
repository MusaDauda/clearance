import * as React from 'react';
import { Field as BaseField } from '@base-ui/react/field';
import { Fieldset as BaseFieldset } from '@base-ui/react/fieldset';
import { Slider as BaseSlider } from '@base-ui/react/slider';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Fieldset({ className, ...props }: BaseFieldset.Root.Props) {
  return (
    <BaseFieldset.Root
      data-slot="fieldset"
      className={cn('flex flex-col gap-4 rounded-[2px] border border-border bg-secondary/40 p-4', className)}
      {...props}
    />
  );
}

export function FieldsetLegend({ className, ...props }: BaseFieldset.Legend.Props) {
  return (
    <BaseFieldset.Legend
      data-slot="fieldset-legend"
      className={cn('text-[11px] font-semibold uppercase tracking-wider text-muted-foreground', className)}
      {...props}
    />
  );
}

export function Field({ className, ...props }: BaseField.Root.Props) {
  return <BaseField.Root data-slot="field" className={cn('flex flex-col gap-1.5', className)} {...props} />;
}

export function FieldLabel({ className, ...props }: BaseField.Label.Props) {
  return (
    <BaseField.Label
      data-slot="field-label"
      className={cn('text-xs font-medium text-foreground', className)}
      {...props}
    />
  );
}

export function FieldDescription({ className, ...props }: BaseField.Description.Props) {
  return (
    <BaseField.Description
      data-slot="field-description"
      className={cn('text-[11px] leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      data-slot="input"
      className={cn(
        'h-9 w-full rounded-[2px] border border-input bg-card px-3 text-[13px] text-foreground',
        'placeholder:text-muted-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export function Slider({
  value,
  min,
  max,
  step = 1,
  onValueChange,
  ariaLabel,
  className,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onValueChange: (val: number) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <BaseSlider.Root
      value={value}
      min={min}
      max={max}
      step={step}
      onValueChange={(next) => onValueChange(Array.isArray(next) ? (next[0] ?? value) : next)}
      className={cn('relative flex w-full touch-none select-none items-center py-2', className)}
    >
      <BaseSlider.Control className="flex w-full cursor-pointer items-center">
        <BaseSlider.Track className="relative h-1.5 w-full grow rounded-[2px] bg-secondary border border-border">
          <BaseSlider.Indicator className="h-full bg-primary" />
          <BaseSlider.Thumb
            aria-label={ariaLabel}
            className="block h-3.5 w-3.5 rounded-[2px] border border-primary bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}

export function Checkbox({
  checked,
  onCheckedChange,
  id,
  label,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  id: string;
  label: string;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5 text-xs text-foreground">
      <BaseCheckbox.Root
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-input bg-card data-[checked]:border-primary data-[checked]:bg-primary data-[checked]:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BaseCheckbox.Indicator>
          <Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      <span>{label}</span>
    </label>
  );
}
