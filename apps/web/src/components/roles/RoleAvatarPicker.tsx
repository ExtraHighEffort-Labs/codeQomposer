import {
  ROLE_AVATARS,
  ROLE_INITIALS,
  type RoleAvatarId,
  roleAvatar,
} from "@t3tools/client-runtime/state/role-cards";
import type { RoleCardDraft } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon, UserRoundIcon } from "lucide-react";
import { useId } from "react";

import { RoleAvatar } from "./RoleIdentity";

const CHOICES = [...ROLE_AVATARS, { id: ROLE_INITIALS, label: msg("Initials") }] as const;

export function RoleAvatarPicker({
  role,
  disabled,
  onChange,
}: {
  readonly role: Pick<RoleCardDraft, "slug" | "shortLabel" | "avatar">;
  readonly disabled: boolean;
  readonly onChange: (avatar: RoleAvatarId | typeof ROLE_INITIALS) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const selected = roleAvatar(role) ?? ROLE_INITIALS;
  const selectedLabel = CHOICES.find((choice) => choice.id === selected)?.label;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <div className="flex items-baseline gap-2">
        <span id={`${id}-label`} className="text-sm font-medium">{gt`Avatar`}</span>
        {/* The checked choice already says this to a screen reader. */}
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          {selectedLabel && m(selectedLabel)}
        </span>
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-1.5">
        {CHOICES.map((choice) => (
          <label
            key={choice.id}
            className="relative grid h-10 min-w-10 place-items-center rounded-lg transition-colors hover:bg-accent has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-ring has-disabled:opacity-64 pointer-coarse:h-11 pointer-coarse:min-w-11"
          >
            <input
              type="radio"
              name={`${id}-avatar`}
              value={choice.id}
              checked={choice.id === selected}
              disabled={disabled}
              className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
              onChange={() => onChange(choice.id)}
            />
            {choice.id === ROLE_INITIALS && !role.shortLabel ? (
              <UserRoundIcon aria-hidden="true" className="size-5 text-muted-foreground" />
            ) : (
              <RoleAvatar role={{ ...role, avatar: choice.id }} size="lg" />
            )}
            <span className="sr-only">{m(choice.label)}</span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -end-0.5 -bottom-0.5 hidden size-4 place-items-center rounded-full bg-primary text-primary-foreground ring-2 ring-popover peer-checked:grid"
            >
              <CheckIcon className="size-2.5" />
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
