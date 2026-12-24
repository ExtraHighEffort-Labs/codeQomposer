import { isPrivateNetworkHost, isTailnetHost } from "@t3tools/shared/hostClassification";

import {
  parseReachableHttpUrl,
  resolveMachineInviteRoutes,
  type ResolveMachineInviteRoutesInput,
} from "../machines/MachineInvite.logic";

export function privatePairingAddress(input: ResolveMachineInviteRoutesInput) {
  if (!input.isPrimary) return null;
  // A browser can already be on Tailscale HTTPS while the server advertises only LAN addresses.
  const current = input.hasDesktopBridge ? null : parseReachableHttpUrl(input.currentHref);
  if (current?.protocol === "https:" && isTailnetHost(current.hostname)) return current.origin;
  const routes = resolveMachineInviteRoutes(input).filter(
    (route) => route.kind !== "public" && isPrivateNetworkHost(new URL(route.httpBaseUrl).hostname),
  );
  const preferred =
    routes.find(
      (route) => route.kind === "tailscale" && route.httpBaseUrl.startsWith("https://"),
    ) ??
    routes.find((route) => route.kind === "tailscale") ??
    routes[0];
  return preferred?.httpBaseUrl ?? null;
}
