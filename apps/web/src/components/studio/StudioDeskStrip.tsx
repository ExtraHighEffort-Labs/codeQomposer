import { useGT } from "gt-react";

import { RoleAvatar } from "../roles/RoleIdentity";
import { StatusMark, type StudioDesk, useStatusLabel } from "./StudioScene";
import "./StudioDeskStrip.css";

/** The team in one line, for when the chat needs the height the picture takes. */
export function StudioDeskStrip({
  desks,
  touch,
  selected,
  onSelect,
  onOpen,
}: {
  readonly desks: readonly StudioDesk[];
  /** A phone, where the line has the whole width and a teammate opens in a sheet. */
  readonly touch: boolean;
  readonly selected: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const statusLabel = useStatusLabel();
  return (
    <ul role="list" data-studio-strip={touch ? "touch" : ""} aria-label={gt`Teammates`}>
      {desks.map(({ role, status, badge }) => {
        const state = statusLabel(status);
        const pressed = selected === role.id;
        return (
          <li key={role.id}>
            <button
              type="button"
              // A name in a message can choose a desk that is out of sight.
              ref={
                pressed
                  ? (chip) => chip?.scrollIntoView({ block: "nearest", inline: "nearest" })
                  : undefined
              }
              data-studio-chip=""
              data-studio-id={role.id}
              aria-label={[role.name, state, badge].filter(Boolean).join(", ")}
              aria-pressed={touch ? undefined : pressed}
              aria-haspopup={touch ? "dialog" : undefined}
              aria-expanded={touch ? pressed : undefined}
              onClick={() => onSelect(role.id)}
              onDoubleClick={() => onOpen(role.id)}
            >
              <StatusMark status={status} />
              <RoleAvatar role={role} size="sm" />
              <span dir="auto" data-studio-chip-name="">
                {role.name}
              </span>
              <span dir="auto" data-studio-chip-short="">
                {role.shortLabel}
              </span>
              <span dir="auto" data-studio-chip-detail={badge ? "badge" : "state"}>
                {badge ?? state}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
