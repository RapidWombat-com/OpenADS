// Ported from OpenSEO (MIT, © Ben Senescu): src/client/components/SegmentedToggle.tsx. See THIRD_PARTY_NOTICES.md.
import { useId, type ReactNode } from "react";
import { cn } from "cn";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/client/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/client/components/ui/tooltip";

interface SegmentedToggleItem<T extends string> {
  value: T;
  icon: ReactNode;
  label: string;
  description?: string;
  indicator?: ReactNode;
}

/** A single-choice segmented control. Each item is a toggle with `aria-pressed`. */
export function SegmentedToggle<T extends string>({
  items,
  value,
  onChange,
  showLabels = false,
  "aria-label": ariaLabel,
  className,
}: {
  items: SegmentedToggleItem<T>[];
  value: T;
  onChange: (value: T) => void;
  showLabels?: boolean;
  "aria-label"?: string;
  className?: string;
}) {
  const descriptionPrefix = useId();
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      size="sm"
      spacing={0.5}
      value={[value]}
      onValueChange={(next) => {
        // A press on the active item empties the group. Keep one item on.
        const picked = items.find((item) => item.value === next[0]);
        if (picked) onChange(picked.value);
      }}
      // A border (not an inset ring) keeps the padding clear, and the larger outer
      // radius keeps the pressed pill concentric with the track.
      className={cn("max-w-full flex-wrap rounded-lg border border-border bg-muted p-0.5 data-[size=sm]:rounded-lg", className)}
    >
      {items.map((item) => {
        const descriptionId = item.description ? `${descriptionPrefix}-${item.value}` : undefined;
        const toggle = (
          <ToggleGroupItem
            key={item.value}
            value={item.value}
            aria-label={showLabels ? undefined : item.label}
            aria-describedby={descriptionId}
            title={item.description ? undefined : item.label}
            className="h-[22px] text-muted-foreground aria-pressed:bg-primary/15 aria-pressed:text-primary"
          >
            {item.icon}
            {showLabels && (
              // Trim the line box to cap height so the text centers optically
              // with the icon instead of riding high on the font's ascender.
              <span className="[text-box:trim-both_cap_alphabetic]">
                {item.label}
              </span>
            )}
            {item.indicator}
          </ToggleGroupItem>
        );
        if (!item.description) return toggle;
        return (
          <Tooltip key={item.value}>
            <TooltipTrigger render={toggle} />
            <TooltipContent id={descriptionId} role="tooltip" keepMounted>{item.description}</TooltipContent>
          </Tooltip>
        );
      })}
    </ToggleGroup>
  );
}
