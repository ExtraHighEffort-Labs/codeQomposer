import { ROLE_TEMPLATES, type RoleTemplate } from "@t3tools/client-runtime/state/role-cards";
import { useGT, useMessages } from "gt-react";
import { FilePlusIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { RoleAvatar } from "./RoleIdentity";

const BLANK = "blank";

/** Takes back the toggle's side padding, so five labels fit beside each other on a phone. */
function Tile({ picture, children }: { readonly picture: ReactNode; readonly children: string }) {
  return (
    <span className="-mx-2 flex min-w-0 flex-col items-center gap-1 py-1">
      <span className="grid size-6 place-items-center">{picture}</span>
      <span className="max-w-full truncate max-[22rem]:text-2xs">{children}</span>
    </span>
  );
}

/** Optional starting points for a new role. Null is a blank one. */
export function RoleTemplates({
  selected,
  disabled,
  onSelect,
}: {
  readonly selected: RoleTemplate["id"] | null;
  readonly disabled: boolean;
  readonly onSelect: (template: RoleTemplate | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const labelId = useId();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <span id={labelId} className="text-base/4.5 font-medium sm:text-sm/4">
        {gt`Start from a template`}
      </span>
      <ToggleGroup
        size="segmented-multiline"
        aria-labelledby={labelId}
        className="grid w-full grid-cols-5"
        disabled={disabled}
        value={[selected ?? BLANK]}
        onValueChange={([value]) => {
          if (value === undefined) return;
          onSelect(ROLE_TEMPLATES.find((template) => template.id === value) ?? null);
        }}
      >
        <Toggle value={BLANK}>
          <Tile picture={<FilePlusIcon aria-hidden="true" className="size-5" />}>
            {gt({ context: "start a new role without a template" })`Blank`}
          </Tile>
        </Toggle>
        {ROLE_TEMPLATES.map((template) => (
          <Toggle key={template.id} value={template.id} aria-label={m(template.label)}>
            <Tile picture={<RoleAvatar role={{ ...template.draft, slug: template.id }} />}>
              {m(template.tile ?? template.label)}
            </Tile>
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}
