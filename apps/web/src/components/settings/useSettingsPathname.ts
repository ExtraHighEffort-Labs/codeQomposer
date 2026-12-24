import { useLocation, useMatch } from "@tanstack/react-router";

import { SETTINGS_SECTION_LABELS, type SettingsPath } from "./settingsSearch";

const trimmed = (pathname: string) => pathname.replace(/\/+$/, "");

export function isSettingsPath(pathname: string): pathname is SettingsPath {
  return Object.hasOwn(SETTINGS_SECTION_LABELS, pathname);
}

/** The page this is part of. The location names the next one while that is still loading. */
export function useSettingsPathname() {
  const own = trimmed(useMatch({ strict: false, select: (match) => match.pathname }));
  const shown = trimmed(useLocation({ select: (location) => location.pathname }));
  return isSettingsPath(own) ? own : shown;
}
