import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { SettingsScopeSearch } from "./settingsScope";
import type { SettingsPath } from "./settingsSearch";

/** Names a setting kept on another page, says where it stands, and opens it there. */
export function SettingsLinkItem({
  to,
  hash = "",
  scope,
  title,
  note,
  value,
}: {
  to: SettingsPath | "/usage";
  hash?: string;
  /** Opens the page on another target than the one chosen here; without it the choice is kept. */
  scope?: SettingsScopeSearch;
  title: ReactNode;
  note?: ReactNode;
  value?: ReactNode;
}) {
  return (
    <Link
      to={to}
      hash={hash}
      {...(scope ? { search: scope } : {})}
      replace={to !== "/usage"}
      hashScrollIntoView={false}
      state={{ settingsTargetHighlight: true }}
      className="mh-set-item"
    >
      <span className="mh-set-item-body">
        <span className="mh-set-item-title">{title}</span>
        {note ? <span className="mh-set-item-note">{note}</span> : null}
      </span>
      <span className="mh-set-item-end">
        {value}
        <ChevronRightIcon aria-hidden />
      </span>
    </Link>
  );
}
