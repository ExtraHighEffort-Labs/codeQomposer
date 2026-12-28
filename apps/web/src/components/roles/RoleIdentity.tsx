import type { RoleCardDraft } from "@t3tools/contracts";

import { cn } from "~/lib/utils";

/** The role's initials. The name always sits beside it, so screen readers skip it. */
export function RoleAvatar({
  role,
  current = false,
}: {
  readonly role: Pick<RoleCardDraft, "shortLabel">;
  readonly current?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid h-6 min-w-6 shrink-0 place-items-center rounded-md border px-1 text-xs font-semibold transition-colors",
        current
          ? "border-transparent bg-primary text-primary-foreground"
          : "bg-secondary text-secondary-foreground",
      )}
    >
      {role.shortLabel}
    </span>
  );
}
