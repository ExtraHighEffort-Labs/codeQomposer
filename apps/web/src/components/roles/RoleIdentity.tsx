import { roleAvatar } from "@t3tools/client-runtime/state/role-cards";
import type { RoleCardDraft } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { RoleAvatarArt } from "./RoleAvatarArt";

const SIZES = {
  xs: { picture: "size-4.5 rounded-sm", initials: "h-4.5 min-w-4.5 rounded-sm px-0.5 text-2xs" },
  sm: { picture: "size-5 rounded-sm", initials: "h-5 min-w-5 rounded-sm px-0.5 text-2xs" },
  default: { picture: "size-6 rounded-md", initials: "h-6 min-w-6 rounded-md px-1 text-xs" },
  lg: { picture: "size-7 rounded-md", initials: "h-7 min-w-7 rounded-md px-1 text-xs" },
} as const;

/** The role's picture or initials. The name always sits beside it, so screen readers skip it. */
export function RoleAvatar({
  role,
  current = false,
  size = "default",
}: {
  readonly role: Pick<RoleCardDraft, "slug" | "shortLabel" | "avatar">;
  /** Fills initials with the primary color. A picture keeps its own. */
  readonly current?: boolean;
  readonly size?: keyof typeof SIZES;
}) {
  const picture = roleAvatar(role);
  if (picture) {
    return (
      <span
        aria-hidden="true"
        className={cn("block shrink-0 overflow-hidden", SIZES[size].picture)}
      >
        <RoleAvatarArt id={picture} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      dir="auto"
      className={cn(
        "grid shrink-0 place-items-center font-semibold transition-colors",
        SIZES[size].initials,
        current ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground",
      )}
    >
      {role.shortLabel}
    </span>
  );
}
