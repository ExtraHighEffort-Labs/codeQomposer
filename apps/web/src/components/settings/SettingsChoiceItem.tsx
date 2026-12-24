import type { ReactNode } from "react";

import { SelectItem } from "../ui/select";

/** A choice in a settings menu, with a line on what it does where its name does not say. */
export function SettingsChoiceItem({
  value,
  label,
  note,
  disabled = false,
}: {
  readonly value: string;
  readonly label: ReactNode;
  readonly note?: ReactNode;
  readonly disabled?: boolean;
}) {
  return (
    <SelectItem hideIndicator value={value} disabled={disabled}>
      {note ? (
        <span className="mh-set-general-choice">
          <span>{label}</span>
          <span>{note}</span>
        </span>
      ) : (
        label
      )}
    </SelectItem>
  );
}
