import { PreviewCard as BasePreviewCard } from '@base-ui/react/preview-card';
import { cn } from '@/lib/utils';

export const PreviewCard = BasePreviewCard.Root;
export const PreviewCardTrigger = BasePreviewCard.Trigger;

export function PreviewCardPopup({ className, children, ...props }: BasePreviewCard.Popup.Props) {
  return (
    <BasePreviewCard.Portal>
      <BasePreviewCard.Positioner sideOffset={8} className="z-50">
        <BasePreviewCard.Popup
          data-slot="preview-card-popup"
          className={cn(
            'w-80 rounded-[4px] border border-border-strong bg-popover p-4 text-xs text-popover-foreground shadow-xl',
            className,
          )}
          {...props}
        >
          {children}
        </BasePreviewCard.Popup>
      </BasePreviewCard.Positioner>
    </BasePreviewCard.Portal>
  );
}
