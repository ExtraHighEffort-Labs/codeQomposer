import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "~/lib/utils";

// Joined outline segments stay out: one of them shrinking would open gaps in the shared border.
const pressClassName =
  "transition-[opacity,scale] [&:active:not([aria-haspopup]):not([aria-disabled=true])]:scale-(--motion-press) [&:active:not([aria-haspopup]):not([aria-disabled=true])]:duration-(--motion-press-in)";

const toggleVariants = cva(
  "[&_svg]:-mx-0.5 relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-medium text-base text-foreground outline-none transition-shadow before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 aria-disabled:opacity-64 data-pressed:bg-input/64 data-pressed:text-accent-foreground sm:text-sm [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 forced-colors:data-pressed:bg-[Highlight]! forced-colors:data-pressed:text-[HighlightText]! forced-colors:data-pressed:forced-color-adjust-none forced-colors:data-pressed:[&_*]:text-[HighlightText]!",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 min-w-7 rounded-md px-[calc(--spacing(1)-1px)] text-xs before:rounded-[calc(var(--radius-md)-1px)] [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 min-w-9 px-[calc(--spacing(2)-1px)] sm:h-8 sm:min-w-8",
        lg: "h-10 min-w-10 px-[calc(--spacing(2.5)-1px)] sm:h-9 sm:min-w-9",
        segmented:
          "h-6 min-w-0 rounded-md px-2.5 text-xs before:rounded-[calc(var(--radius-md)-1px)]",
        "segmented-sm":
          "h-5 min-w-0 rounded-md px-2 text-xs before:rounded-[calc(var(--radius-md)-1px)] sm:text-xs",
        "segmented-multiline":
          "min-h-6 min-w-0 shrink rounded-md px-2 py-0.5 text-xs whitespace-normal wrap-anywhere before:rounded-[calc(var(--radius-md)-1px)]",
        sm: "h-8 min-w-8 px-[calc(--spacing(1.5)-1px)] sm:h-7 sm:min-w-7",
        xs: "h-7 min-w-7 px-[calc(--spacing(1)-1px)] sm:h-6 sm:min-w-6 rounded-md",
      },
      variant: {
        default: ["border-transparent", pressClassName],
        pill: [
          "border-transparent rounded-full px-3 font-normal text-muted-foreground data-pressed:text-foreground",
          pressClassName,
        ],
        ghost: [
          "border-transparent text-foreground shadow-none [:disabled,:active,[data-pressed]]:shadow-none before:shadow-none data-pressed:bg-(--contrast-accent) data-pressed:text-accent-foreground disabled:opacity-100 disabled:text-muted-foreground disabled:[&_svg]:opacity-100",
          pressClassName,
        ],
        outline:
          "border-input bg-background not-dark:bg-clip-padding shadow-xs/5 not-disabled:not-active:not-data-pressed:before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:data-pressed:bg-input dark:hover:bg-input/64 dark:not-disabled:not-active:not-data-pressed:before:shadow-[0_-1px_--theme(--color-white/6%)] dark:not-disabled:not-data-pressed:before:shadow-[0_-1px_--theme(--color-white/2%)] [:disabled,:active,[data-pressed]]:shadow-none",
        segmented: [
          "border-transparent text-muted-foreground shadow-none before:shadow-none hover:bg-accent hover:text-foreground data-pressed:border-input data-pressed:bg-card data-pressed:text-foreground",
          // The marker toggle-glide.ts moves between segments. It is unseen at rest, and unpressed
          // segments sit above it so it passes behind their labels.
          "data-glides:data-pressed:border-transparent data-glides:data-pressed:bg-transparent data-glides:data-pressed:before:opacity-100 not-data-pressed:z-1 before:-inset-px before:-z-1 before:origin-top-left before:rounded-md before:border before:border-input before:bg-card before:opacity-0",
          pressClassName,
        ],
      },
    },
  },
);

function Toggle({
  className,
  variant,
  size,
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      className={cn(toggleVariants({ className, size, variant }))}
      data-slot="toggle"
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
