import type { AdvertisedEndpoint } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMachineInviteUrl,
  parseReachableHttpUrl,
  remoteBrowserAddress,
  resolveMachineInviteRoutes,
  selectMachineInviteRoute,
} from "./MachineInvite.logic";

const tailscaleHttpsEndpoint: AdvertisedEndpoint = {
  id: "tailscale-magicdns:host.tail.ts.net",
  label: "Tailscale HTTPS",
  provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: false },
  httpBaseUrl: "https://host.tail.ts.net/",
  wsBaseUrl: "wss://host.tail.ts.net/",
  reachability: "private-network",
  compatibility: { hostedHttpsApp: "compatible", desktopApp: "compatible" },
  source: "desktop-addon",
  status: "available",
};

const lanEndpoint: AdvertisedEndpoint = {
  id: "desktop-lan:http://192.168.1.42:3773",
  label: "Local network",
  provider: { id: "core", label: "Desktop", kind: "core", isAddon: false },
  httpBaseUrl: "http://192.168.1.42:3773",
  wsBaseUrl: "ws://192.168.1.42:3773",
  reachability: "lan",
  compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
  source: "desktop-core",
  status: "available",
};

const loopbackEndpoint: AdvertisedEndpoint = {
  id: "desktop-loopback:3773",
  label: "This machine",
  provider: { id: "core", label: "Desktop", kind: "core", isAddon: false },
  httpBaseUrl: "http://127.0.0.1:3773",
  wsBaseUrl: "ws://127.0.0.1:3773",
  reachability: "loopback",
  compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
  source: "desktop-core",
  status: "available",
};

describe("parseReachableHttpUrl", () => {
  it.each([
    [null, null],
    ["", null],
    ["t3code://app/machines", null],
    ["alice@devbox.local", null],
    ["http://127.0.0.1:3773", null],
    ["http://localhost:5173", null],
    ["http://[::1]:3773", null],
    ["http://0.0.0.0:3773", null],
    ["http://192.168.1.42:3773/settings", "http://192.168.1.42:3773"],
    ["https://desk.tail123.ts.net:8443/", "https://desk.tail123.ts.net:8443"],
  ] as const)("rejects loopback/non-http and normalizes %j", (raw, expectedOrigin) => {
    expect(parseReachableHttpUrl(raw)?.origin ?? null).toBe(expectedOrigin);
  });
});

describe("resolveMachineInviteRoutes", () => {
  it("never leaks primary desktop endpoints or currentHref onto a remote host", () => {
    const routes = resolveMachineInviteRoutes({
      isPrimary: false,
      hasDesktopBridge: true,
      targetTag: "SshConnectionTarget",
      displayUrl: "alice@remote-box",
      directEndpoints: undefined,
      desktopNetworkAccess: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.1.42:3773",
        advertisedEndpoints: [tailscaleHttpsEndpoint, lanEndpoint],
      },
      currentHref: "https://laptop.tail.ts.net/machines",
    });

    expect(routes).toEqual([]);
    const remote = {
      targetTag: "SshConnectionTarget",
      displayUrl: "alice@remote-box",
      directEndpoints: undefined,
    } as const;
    expect(remoteBrowserAddress(remote)).toBeNull();
    expect(
      remoteBrowserAddress({
        ...remote,
        directEndpoints: [{ kind: "lan", httpBaseUrl: "https://public.example.com/" }],
      }),
    ).toBeNull();
    expect(
      remoteBrowserAddress({
        ...remote,
        directEndpoints: [
          { kind: "lan", httpBaseUrl: "http://192.168.1.17:3773/" },
          { kind: "tailnet", httpBaseUrl: "https://shop.tail.ts.net/?token=discard" },
        ],
      }),
    ).toBe("https://shop.tail.ts.net");
  });

  it("hides LAN desktop endpoints in local-only mode while keeping available Tailscale HTTPS", () => {
    const routes = resolveMachineInviteRoutes({
      isPrimary: true,
      hasDesktopBridge: true,
      targetTag: "PrimaryConnectionTarget",
      displayUrl: "http://127.0.0.1:3773",
      directEndpoints: undefined,
      desktopNetworkAccess: {
        mode: "local-only",
        endpointUrl: "http://127.0.0.1:3773",
        advertisedEndpoints: [loopbackEndpoint, lanEndpoint, tailscaleHttpsEndpoint],
      },
    });

    expect(routes.map((route) => ({ kind: route.kind, origin: route.httpBaseUrl }))).toEqual([
      { kind: "tailscale", origin: "https://host.tail.ts.net" },
    ]);
  });

  it("deduplicates direct endpoints against desktop advertised endpoints and preserves kind", () => {
    const routes = resolveMachineInviteRoutes({
      isPrimary: true,
      hasDesktopBridge: true,
      targetTag: "PrimaryConnectionTarget",
      displayUrl: "http://127.0.0.1:3773",
      directEndpoints: [
        { kind: "tailnet", httpBaseUrl: "https://host.tail.ts.net/" },
        { kind: "lan", httpBaseUrl: "http://10.0.0.5:3773/" },
      ],
      desktopNetworkAccess: {
        mode: "network-accessible",
        endpointUrl: null,
        advertisedEndpoints: [tailscaleHttpsEndpoint, loopbackEndpoint],
      },
    });

    expect(
      routes.map((route) => ({
        kind: route.kind,
        origin: route.httpBaseUrl,
        hasAdvertised: route.advertisedEndpoint !== undefined,
      })),
    ).toEqual([
      { kind: "tailscale", origin: "https://host.tail.ts.net", hasAdvertised: true },
      { kind: "lan", origin: "http://10.0.0.5:3773", hasAdvertised: false },
    ]);
  });

  it("falls back to non-loopback Bearer displayUrl for older remote servers without directEndpoints", () => {
    const routes = resolveMachineInviteRoutes({
      isPrimary: false,
      hasDesktopBridge: false,
      targetTag: "BearerConnectionTarget",
      displayUrl: "http://192.168.1.90:3773",
      directEndpoints: undefined,
      desktopNetworkAccess: null,
    });

    expect(routes.map((route) => ({ kind: route.kind, origin: route.httpBaseUrl }))).toEqual([
      { kind: "lan", origin: "http://192.168.1.90:3773" },
    ]);
  });

  it("falls back to non-loopback currentHref for web primary without directEndpoints", () => {
    const routes = resolveMachineInviteRoutes({
      isPrimary: true,
      hasDesktopBridge: false,
      targetTag: "PrimaryConnectionTarget",
      displayUrl: "http://127.0.0.1:3773",
      directEndpoints: undefined,
      desktopNetworkAccess: null,
      currentHref: "https://studio.example.ts.net/machines",
    });

    expect(routes.map((route) => ({ kind: route.kind, origin: route.httpBaseUrl }))).toEqual([
      { kind: "tailscale", origin: "https://studio.example.ts.net" },
    ]);
  });
});

describe("selectMachineInviteRoute and buildMachineInviteUrl", () => {
  const routes = resolveMachineInviteRoutes({
    isPrimary: true,
    hasDesktopBridge: true,
    targetTag: "PrimaryConnectionTarget",
    displayUrl: null,
    directEndpoints: undefined,
    desktopNetworkAccess: {
      mode: "network-accessible",
      endpointUrl: null,
      advertisedEndpoints: [lanEndpoint, tailscaleHttpsEndpoint],
    },
  });

  it("prefers explicit selection, then saved preference key, then Tailscale HTTPS", () => {
    expect(selectMachineInviteRoute(routes, null, null)?.kind).toBe("tailscale");
    expect(selectMachineInviteRoute(routes, null, "desktop-core:lan:http")?.kind).toBe("lan");
    expect(
      selectMachineInviteRoute(routes, tailscaleHttpsEndpoint.id, "desktop-core:lan:http")?.kind,
    ).toBe("tailscale");
  });

  it("builds a direct pairing link for non-hosted LAN routes", () => {
    const lanRoute = routes.find((route) => route.kind === "lan")!;
    expect(buildMachineInviteUrl(lanRoute, "PAIRCODE")).toBe(
      "http://192.168.1.42:3773/pair#token=PAIRCODE",
    );
  });
});
