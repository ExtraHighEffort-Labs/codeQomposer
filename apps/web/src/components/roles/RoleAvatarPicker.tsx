import {
  ROLE_AVATARS,
  ROLE_INITIALS,
  type RoleAvatarId,
  roleAvatar,
} from "@t3tools/client-runtime/state/role-cards";
import type { RoleCardDraft } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, UserRoundIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { RoleAvatar } from "./RoleIdentity";

const INITIALS = { id: ROLE_INITIALS, label: msg("Initials") } as const;
const CHOICES = [...ROLE_AVATARS, INITIALS] as const;

const tile =
  "relative grid h-9.5 min-w-9.5 shrink-0 place-items-center rounded-lg border border-input bg-background px-0.5";

type AvatarRole = Pick<RoleCardDraft, "slug" | "shortLabel" | "avatar">;

/** The role's picture. A role without a name yet has no initials to show. */
function Picture({ role }: { readonly role: AvatarRole }) {
  return role.shortLabel || roleAvatar(role) ? (
    <RoleAvatar role={role} size="lg" />
  ) : (
    <UserRoundIcon aria-hidden="true" className="size-5 text-muted-foreground" />
  );
}

/** The picture beside a role's name. Choosing it opens the others. */
export function RoleAvatarPicker({
  role,
  canChoose,
  disabled,
  onChange,
}: {
  readonly role: AvatarRole;
  /** False where the host would discard the choice. */
  readonly canChoose: boolean;
  readonly disabled: boolean;
  readonly onChange: (avatar: RoleAvatarId | typeof ROLE_INITIALS) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [open, setOpen] = useState(false);
  const picture = roleAvatar(role);
  const selected = ROLE_AVATARS.find((choice) => choice.id === picture) ?? INITIALS;
  const selectedLabel = m(selected.label);
  if (!canChoose) {
    return (
      <span className={tile}>
        <Picture role={role} />
      </span>
    );
  }
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            aria-label={gt`Avatar: ${{ avatar: selectedLabel }}`}
            className={cn(
              tile,
              "cursor-pointer transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-64 data-popup-open:bg-accent pointer-coarse:after:absolute pointer-coarse:after:-inset-1",
            )}
          />
        }
      >
        <Picture role={role} />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -end-1 -bottom-1 grid size-3.5 place-items-center rounded-full border border-input bg-popover text-muted-foreground"
        >
          <ChevronDownIcon className="size-2.5" />
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact">
        <div className="grid grid-cols-1 gap-2 py-1">
          <div className="flex items-baseline justify-between gap-3">
            <PopoverTitle>{gt`Avatar`}</PopoverTitle>
            {/* The checked choice already says this to a screen reader. */}
            <span aria-hidden="true" className="text-xs text-muted-foreground">
              {selectedLabel}
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label={gt`Avatar`}
            className="grid grid-cols-[repeat(7,auto)] gap-1 pointer-coarse:grid-cols-[repeat(5,auto)]"
          >
            {CHOICES.map((choice) => (
              <label
                key={choice.id}
                className="relative grid h-9 min-w-9 place-items-center rounded-lg transition-colors hover:bg-accent has-checked:bg-accent has-checked:inset-ring-2 has-checked:inset-ring-primary has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-ring pointer-coarse:h-11 pointer-coarse:min-w-11 forced-colors:has-checked:bg-[Highlight]"
              >
                <input
                  type="radio"
                  name={`${id}-avatar`}
                  value={choice.id}
                  checked={choice.id === selected.id}
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  onChange={() => onChange(choice.id)}
                  onClick={(event) => {
                    // An arrow key also clicks the radio it moves to, and that must not close the list.
                    if (event.detail > 0) setOpen(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    setOpen(false);
                  }}
                />
                <Picture role={{ ...role, avatar: choice.id }} />
                <span className="sr-only">{m(choice.label)}</span>
              </label>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
