import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

/** Rows of one section, parted by hairlines. `plain` leaves the spacing to its children. */
export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: "grouped" | "plain";
  divided?: boolean;
}) {
  return (
    <div
      data-slot="settings-group"
      {...props}
      data-divided={variant === "grouped" && divided ? "" : undefined}
      className={cn("mh-set-group", className)}
    />
  );
}
