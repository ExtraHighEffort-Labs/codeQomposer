import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

export function ThreadDetailsSection({
  headingId,
  title,
  actions,
  showHeading = true,
  children,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  headingId: string;
  title: string;
  actions?: ReactNode;
  showHeading?: boolean;
}) {
  return (
    <section
      {...props}
      aria-labelledby={showHeading ? headingId : undefined}
      aria-label={showHeading ? undefined : title}
      // A row can still render nothing (a fresh draft quiets Git actions), so an empty section
      // collapses, and a divider only follows a section that has content.
      className="td-section has-[>div:last-child:empty]:hidden"
    >
      <div
        className={cn(
          "flex min-h-7 min-w-0 items-center justify-between gap-2 px-2.5",
          !showHeading && "hidden",
        )}
      >
        <h3 id={headingId} className="td-heading min-w-0 truncate select-none">
          {title}
        </h3>
        {actions ? (
          <div className="flex min-w-0 items-center justify-end gap-1">{actions}</div>
        ) : null}
      </div>
      {children}
    </section>
  );
}
