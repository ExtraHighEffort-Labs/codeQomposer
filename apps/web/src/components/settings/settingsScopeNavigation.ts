import { redirect, type ParsedLocation, type SearchMiddleware } from "@tanstack/react-router";

import {
  connectionViewForAnchor,
  isMachineWorkspace,
  legacyConnectionWorkspace,
  machineDetailsSearch,
  machineSearch,
  type MachineSearch,
} from "../machines/machineNavigation";
import { validateSettingsScopeSearch, type SettingsScopeSearch } from "./settingsScope";
import { movedSettingsPath } from "./settingsSearch";

export function validateSettingsRouteSearch(raw: Record<string, unknown>) {
  const scope = validateSettingsScopeSearch(raw);
  if (
    typeof raw.environmentId === "string" &&
    raw.environmentId.trim().length > 0 &&
    scope.machine === undefined &&
    scope.project === undefined
  ) {
    return { ...scope, machine: raw.environmentId };
  }
  return scope;
}

const SCOPE_KEYS = [
  "project",
  "machine",
  "checkout",
] as const satisfies readonly (keyof SettingsScopeSearch)[];
const TARGET_INPUT_KEYS = [...SCOPE_KEYS, "environmentId"];

export const retainSettingsScope: SearchMiddleware<SettingsScopeSearch> = ({ search, next }) => {
  const result = next(search);
  if (TARGET_INPUT_KEYS.some((key) => Object.hasOwn(result, key))) return result;
  const previousScope = Object.fromEntries(
    SCOPE_KEYS.filter((key) => search[key] !== undefined).map((key) => [key, search[key]]),
  );
  return { ...previousScope, ...result };
};

export function redirectSettingsEntry({ location }: { location: ParsedLocation }) {
  const pathname = location.pathname.replace(/\/+$/, "");
  if (pathname === "/settings") {
    throw redirect({ to: "/settings/general", search: true, hash: true, replace: true });
  }
  const moved = movedSettingsPath(pathname, location.hash);
  // The Limits tab of the old Providers link opens on Providers itself.
  if (
    moved === "/settings/limits" &&
    "view" in location.search &&
    location.search.view === "limits"
  )
    return;
  if (pathname === "/settings/storage" && !location.hash) {
    throw redirect({ to: "/settings/maintenance", search: true, hash: "storage", replace: true });
  }
  if (moved) throw redirect({ to: moved, search: true, hash: true, replace: true });
}

// Reads the address, not the matched search: while a link on this same page preloads, the router
// still hands beforeLoad the search of the page on screen, and the redirect would never settle.
export function redirectConnectionsEntry({ location }: { location: ParsedLocation }) {
  const raw: Record<string, unknown> = { ...location.search };
  const search: MachineSearch = {
    ...validateSettingsRouteSearch(raw),
    ...machineDetailsSearch(raw),
  };
  const view = connectionViewForAnchor(location.hash) ?? search.view;
  // An older workspace link names its machine by environment id, beside a raw project id.
  const environmentId = typeof raw.environmentId === "string" ? raw.environmentId : undefined;
  const legacyWorkspace = legacyConnectionWorkspace({
    ...search,
    machine: search.machine ?? environmentId,
  });
  if (isMachineWorkspace(view)) {
    throw redirect({
      to: "/machines",
      search: legacyWorkspace ?? machineSearch({ ...search, project: undefined }),
      state: true,
      hash: true,
      replace: true,
    });
  }
  if (legacyWorkspace || view !== search.view) {
    throw redirect({
      to: "/settings/connections",
      search: { ...(legacyWorkspace ?? search), view },
      state: true,
      hash: true,
      replace: true,
    });
  }
}
