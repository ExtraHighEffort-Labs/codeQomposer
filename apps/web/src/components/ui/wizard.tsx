import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { AnimatedHeight } from "../AnimatedHeight";
import { DialogPopup, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./dialog";
import { ScrollArea } from "./scroll-area";

export function WizardPopup({
  children,
  size = "default",
  height = "auto",
  ...props
}: Omit<ComponentProps<typeof DialogPopup>, "className" | "style"> & {
  readonly size?: "default" | "wide";
  /** "fixed" keeps one height for every step: the panel fills it and scrolls. */
  readonly height?: "auto" | "fixed";
}) {
  return (
    <DialogPopup
      {...props}
      className={cn(
        size === "wide" ? "max-w-3xl" : "max-w-xl",
        height === "fixed" && "h-[min(44rem,calc(100dvh-3rem))]",
      )}
    >
      <div
        className={cn(
          "flex min-h-0 flex-col overflow-x-clip",
          height === "fixed" && [
            "h-full *:data-[slot=dialog-panel]:flex-1",
            // Too short to share the height out: everything keeps its own and scrolls together.
            "[@media(max-height:32rem)]:overflow-y-auto [@media(max-height:32rem)]:*:shrink-0 [@media(max-height:32rem)]:*:data-[slot=dialog-panel]:flex-none",
          ],
        )}
      >
        {children}
      </div>
    </DialogPopup>
  );
}

export function WizardHeader({
  title,
  description,
  identity,
  children,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly identity?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <DialogHeader>
      <DialogTitle className={identity ? "sr-only" : undefined}>{title}</DialogTitle>
      {identity}
      {description ? <DialogDescription>{description}</DialogDescription> : null}
      {children}
    </DialogHeader>
  );
}

export function WizardFooter({
  children,
  leading,
}: {
  readonly children: ReactNode;
  readonly leading?: ReactNode;
}) {
  return (
    <DialogFooter variant="bare" className={leading ? "sm:justify-between" : undefined}>
      {leading}
      {leading ? (
        <div className="flex flex-col-reverse gap-2 sm:flex-row">{children}</div>
      ) : (
        children
      )}
    </DialogFooter>
  );
}

export function WizardSteps({
  steps,
  currentStep,
  summaries,
  showSummaries = false,
  onStepChange,
  isStepDisabled,
}: {
  readonly steps: readonly string[];
  readonly currentStep: number;
  readonly summaries?: readonly (string | null)[];
  readonly showSummaries?: boolean;
  readonly isStepDisabled?: (step: number) => boolean;
  readonly onStepChange?: (step: number) => void;
}) {
  const gt = useGT();
  const Step = onStepChange ? "button" : "div";
  return (
    <ol className="flex flex-wrap gap-x-5 gap-y-1" role="list" aria-label={gt`Setup progress`}>
      {steps.map((step, index) => (
        <li key={step} className="min-w-0">
          <Step
            {...(onStepChange
              ? { type: "button" as const, disabled: isStepDisabled?.(index) }
              : {})}
            className={cn(
              "flex min-w-0 max-w-full items-center gap-1.5 rounded-sm py-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              onStepChange &&
                "cursor-pointer motion-row enabled:hover:text-foreground enabled:hover:underline disabled:cursor-default",
              index === currentStep
                ? "font-semibold text-foreground forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]! forced-colors:forced-color-adjust-none"
                : "text-muted-foreground",
            )}
            aria-current={index === currentStep ? "step" : undefined}
            aria-label={
              index < currentStep && summaries?.[index]
                ? gt`${{ step }}, step ${{ number: index + 1 }}, ${{ summary: summaries[index] }}`
                : gt`${{ step }}, step ${{ number: index + 1 }}`
            }
            onClick={onStepChange ? () => onStepChange(index) : undefined}
          >
            <span className="shrink-0 tabular-nums" aria-hidden>
              {index < currentStep ? <CheckIcon className="size-3.5" /> : index + 1}
            </span>
            <span className="min-w-0 truncate">
              {step}
              {showSummaries && index < currentStep && summaries?.[index]
                ? `: ${summaries[index]}`
                : null}
            </span>
          </Step>
        </li>
      ))}
    </ol>
  );
}

export function WizardPanel({
  children,
  holdHeight = false,
  className,
}: {
  readonly children: ReactNode;
  readonly holdHeight?: boolean;
  readonly className?: string;
}) {
  return (
    <div data-slot="dialog-panel" className="flex min-h-0 min-w-0 flex-col">
      <ScrollArea observeContent>
        <div className={cn("px-6 pt-1 pb-3", className)}>
          <AnimatedHeight holdHeight={holdHeight}>{children}</AnimatedHeight>
        </div>
      </ScrollArea>
    </div>
  );
}
