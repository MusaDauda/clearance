import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SelectOption<T extends string = string> {
  readonly label: string;
  readonly value: T;
}

export function Select<T extends string>({
  items,
  value,
  onValueChange,
  ariaLabel,
  placeholder,
  className,
}: {
  items: readonly SelectOption<T>[];
  value: T;
  onValueChange: (next: T) => void;
  ariaLabel: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <BaseSelect.Root
      items={items as SelectOption<T>[]}
      value={value}
      onValueChange={(next) => {
        if (typeof next === 'string') onValueChange(next as T);
      }}
    >
      <BaseSelect.Trigger
        aria-label={ariaLabel}
        data-slot="select-trigger"
        className={cn(
          'inline-flex h-8 cursor-pointer items-center justify-between gap-2 rounded-[2px] border border-border-strong bg-card px-2.5 text-xs font-medium text-foreground',
          'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <BaseSelect.Value placeholder={placeholder} className="truncate" />
        <BaseSelect.Icon>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={6} alignItemWithTrigger={false} className="z-50">
          <BaseSelect.Popup
            data-slot="select-popup"
            className="min-w-[11rem] rounded-[2px] border border-border-strong bg-popover p-1 text-popover-foreground shadow-xl"
          >
            <BaseSelect.List className="flex flex-col gap-0.5">
              {items.map((item) => (
                <BaseSelect.Item
                  key={item.value}
                  value={item.value}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[2px] px-2.5 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[selected]:font-semibold"
                >
                  <BaseSelect.ItemText>{item.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator>
                    <Check className="h-3.5 w-3.5 text-foreground" aria-hidden="true" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
