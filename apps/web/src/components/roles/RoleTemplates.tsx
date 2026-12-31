import { ROLE_TEMPLATES, type RoleTemplate } from "@t3tools/client-runtime/state/role-cards";
import { useGT, useMessages } from "gt-react";
import { useId } from "react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { RoleAvatar } from "./RoleIdentity";

const BLANK = "blank";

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
    <div className="grid min-w-0 grid-cols-1 items-center gap-2 sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:gap-4">
      <span id={labelId} className="text-sm font-medium">{gt`Start from`}</span>
      <ToggleGroup
        size="default"
        aria-labelledby={labelId}
        className="w-full"
        disabled={disabled}
        value={[selected ?? BLANK]}
        onValueChange={([value]) => {
          if (value === undefined) return;
          onSelect(ROLE_TEMPLATES.find((template) => template.id === value) ?? null);
        }}
      >
        <div className="flex min-w-0 flex-1 flex-wrap gap-2 *:grow pointer-coarse:gap-y-3">
          <Toggle value={BLANK}>
            {gt({ context: "start a new role without a template" })`Blank`}
          </Toggle>
          {ROLE_TEMPLATES.map((template) => (
            <Toggle key={template.id} value={template.id}>
              <RoleAvatar role={{ ...template.draft, slug: template.id }} size="sm" />
              {m(template.label)}
            </Toggle>
          ))}
        </div>
      </ToggleGroup>
    </div>
  );
}
