import {
  type AdvertisedEndpoint,
  type AuthEnvironmentScope,
  type AuthGrantScope,
  AuthStandardClientScopes,
  type DesktopServerExposureState,
  type ServerDirectEndpoint,
} from "@t3tools/contracts";
import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isTailnetHost,
  isWildcardHost,
} from "@t3tools/shared/hostClassification";

import type { Machine } from "./types";
import {
  endpointDefaultPreferenceKey,
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  resolveAdvertisedEndpointPairingUrl,
  selectQrEndpointOption,
} from "../settings/ConnectionsSettings.logic";
import { resolveDesktopPairingUrl } from "../settings/pairingUrls";

export type MachineInviteRouteKind = "tailscale" | "lan" | "private" | "public";

export interface MachineInviteRoute {
  readonly id: string;
  readonly preferenceKey: string;
  readonly kind: MachineInviteRouteKind;
  readonly label: string | null;
  readonly httpBaseUrl: string;
  readonly hostLabel: string;
  readonly isDefault: boolean;
  readonly qrShareable: true;
  readonly advertisedEndpoint?: AdvertisedEndpoint;
}

export interface ResolveMachineInviteRoutesInput {
  readonly isPrimary: boolean;
  readonly hasDesktopBridge: boolean;
  readonly targetTag: Machine["environment"]["entry"]["target"]["_tag"];
  readonly displayUrl: string | null;
  readonly directEndpoints: ReadonlyArray<ServerDirectEndpoint> | undefined;
  readonly desktopNetworkAccess: {
    readonly mode: DesktopServerExposureState["mode"];
    readonly endpointUrl: string | null;
    readonly advertisedEndpoints: ReadonlyArray<AdvertisedEndpoint>;
  } | null;
  readonly currentHref?: string | null;
}

export function parseReachableHttpUrl(raw: string | null | undefined): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (isLocalLoopbackHost(url.hostname) || isWildcardHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function classifyHostKind(hostname: string): MachineInviteRouteKind {
  if (isTailnetHost(hostname)) return "tailscale";
  if (isPrivateNetworkHost(hostname)) return "lan";
  return "public";
}

function classifyAdvertisedEndpointKind(
  endpoint: AdvertisedEndpoint,
  hostname: string,
): MachineInviteRouteKind {
  if (
    isTailscaleHttpsEndpoint(endpoint) ||
    endpoint.id.startsWith("tailscale-ip:") ||
    endpoint.provider.id.toLowerCase().includes("tailscale") ||
    isTailnetHost(hostname)
  ) {
    return "tailscale";
  }
  if (endpoint.reachability === "lan") return "lan";
  if (endpoint.reachability === "public") return "public";
  return "private";
}

function directEndpointPreferenceKey(kind: ServerDirectEndpoint["kind"], protocol: string): string {
  const scheme = protocol.replace(/:$/u, "");
  if (kind === "tailnet" && scheme === "https") return "tailscale:magicdns:https";
  if (kind === "tailnet" && scheme === "http") return "tailscale:ip:http";
  if (kind === "lan" && scheme === "http") return "desktop-core:lan:http";
  return `server:${kind}:${scheme}`;
}

/**
 * Resolves only reachable non-loopback routes scoped to the target machine so we never
 * advertise loopback addresses or leak the primary desktop's endpoints onto another host.
 */
export function resolveMachineInviteRoutes(
  input: ResolveMachineInviteRoutesInput,
): ReadonlyArray<MachineInviteRoute> {
  const routes: Array<MachineInviteRoute> = [];
  const seenOrigins = new Set<string>();

  const pushRoute = (route: MachineInviteRoute) => {
    if (seenOrigins.has(route.httpBaseUrl)) return;
    seenOrigins.add(route.httpBaseUrl);
    routes.push(route);
  };

  if (input.isPrimary && input.hasDesktopBridge && input.desktopNetworkAccess !== null) {
    const { mode, endpointUrl, advertisedEndpoints } = input.desktopNetworkAccess;
    const isNetworkAccessible = mode === "network-accessible";
    const tailscaleHttps = advertisedEndpoints.find(isTailscaleHttpsEndpoint) ?? null;
    const networkEndpoints = isNetworkAccessible
      ? advertisedEndpoints.filter((endpoint) => !isTailscaleHttpsEndpoint(endpoint))
      : [];
    const visible = tailscaleHttps ? [...networkEndpoints, tailscaleHttps] : networkEndpoints;

    for (const endpoint of visible) {
      if (!isQrShareableEndpoint(endpoint)) continue;
      const parsed = parseReachableHttpUrl(endpoint.httpBaseUrl);
      if (!parsed) continue;
      pushRoute({
        id: endpoint.id,
        preferenceKey: endpointDefaultPreferenceKey(endpoint),
        kind: classifyAdvertisedEndpointKind(endpoint, parsed.hostname),
        label: endpoint.label,
        httpBaseUrl: parsed.origin,
        hostLabel: parsed.host,
        isDefault: endpoint.isDefault === true,
        qrShareable: true,
        advertisedEndpoint: endpoint,
      });
    }

    if (routes.length === 0 && isNetworkAccessible) {
      const parsed = parseReachableHttpUrl(endpointUrl);
      if (parsed) {
        pushRoute({
          id: `desktop-endpoint:${parsed.origin}`,
          preferenceKey: `desktop-core:${classifyHostKind(parsed.hostname)}:${parsed.protocol.replace(/:$/u, "")}`,
          kind: classifyHostKind(parsed.hostname),
          label: null,
          httpBaseUrl: parsed.origin,
          hostLabel: parsed.host,
          isDefault: true,
          qrShareable: true,
        });
      }
    }
  }

  for (const endpoint of input.directEndpoints ?? []) {
    const parsed = parseReachableHttpUrl(endpoint.httpBaseUrl);
    if (!parsed) continue;
    pushRoute({
      id: `direct:${endpoint.kind}:${parsed.origin}`,
      preferenceKey: directEndpointPreferenceKey(endpoint.kind, parsed.protocol),
      kind: endpoint.kind === "tailnet" ? "tailscale" : "lan",
      label: null,
      httpBaseUrl: parsed.origin,
      hostLabel: parsed.host,
      isDefault: false,
      qrShareable: true,
    });
  }

  if (routes.length === 0) {
    if (input.isPrimary && !input.hasDesktopBridge) {
      const parsed = parseReachableHttpUrl(input.currentHref);
      if (parsed) {
        pushRoute({
          id: `origin:${parsed.origin}`,
          preferenceKey: `current-origin:${parsed.protocol.replace(/:$/u, "")}`,
          kind: classifyHostKind(parsed.hostname),
          label: null,
          httpBaseUrl: parsed.origin,
          hostLabel: parsed.host,
          isDefault: true,
          qrShareable: true,
        });
      }
    } else if (!input.isPrimary && input.targetTag === "BearerConnectionTarget") {
      const parsed = parseReachableHttpUrl(input.displayUrl);
      if (parsed) {
        pushRoute({
          id: `bearer:${parsed.origin}`,
          preferenceKey: `bearer:${parsed.protocol.replace(/:$/u, "")}`,
          kind: classifyHostKind(parsed.hostname),
          label: null,
          httpBaseUrl: parsed.origin,
          hostLabel: parsed.host,
          isDefault: true,
          qrShareable: true,
        });
      }
    }
  }

  return routes;
}

export function remoteBrowserAddress(
  host: Pick<ResolveMachineInviteRoutesInput, "targetTag" | "displayUrl" | "directEndpoints">,
): string | null {
  const routes = resolveMachineInviteRoutes({
    ...host,
    isPrimary: false,
    hasDesktopBridge: false,
    desktopNetworkAccess: null,
  }).filter((route) => isPrivateNetworkHost(new URL(route.httpBaseUrl).hostname));
  return selectMachineInviteRoute(routes, null, null)?.httpBaseUrl ?? null;
}

export function selectMachineInviteRoute(
  routes: ReadonlyArray<MachineInviteRoute>,
  selectedId: string | null,
  defaultPreferenceKey: string | null,
): MachineInviteRoute | null {
  if (routes.length === 0) return null;
  if (selectedId !== null) {
    const explicit = routes.find((route) => route.id === selectedId);
    if (explicit) return explicit;
  }
  if (defaultPreferenceKey !== null) {
    const preferred = routes.find((route) => route.preferenceKey === defaultPreferenceKey);
    if (preferred) return preferred;
  }
  return (
    routes.find((route) => route.isDefault) ??
    routes.find(
      (route) => route.kind === "tailscale" && route.httpBaseUrl.startsWith("https://"),
    ) ??
    routes.find((route) => route.kind === "tailscale") ??
    selectQrEndpointOption(routes, null, null)
  );
}

export function buildMachineInviteUrl(route: MachineInviteRoute, credential: string): string {
  return route.advertisedEndpoint
    ? resolveAdvertisedEndpointPairingUrl(route.advertisedEndpoint, credential)
    : resolveDesktopPairingUrl(route.httpBaseUrl, credential);
}

export function defaultInviteScopes(
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
): ReadonlyArray<AuthGrantScope> {
  return AuthStandardClientScopes.filter((scope) => delegatableScopes.includes(scope));
}
