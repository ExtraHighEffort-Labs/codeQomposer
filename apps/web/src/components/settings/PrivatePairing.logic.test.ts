import { expect, it } from "vite-plus/test";

import { privatePairingAddress } from "./PrivatePairing.logic";

it("prefers Tailscale HTTPS to LAN and falls back to a code on a public or local-only page", () => {
  const browser = {
    isPrimary: true,
    hasDesktopBridge: false,
    targetTag: "PrimaryConnectionTarget",
    displayUrl: null,
    desktopNetworkAccess: null,
    directEndpoints: undefined,
  } as const;
  const advertised = {
    ...browser,
    directEndpoints: [
      { kind: "lan", httpBaseUrl: "http://192.168.1.4:3773" },
      { kind: "tailnet", httpBaseUrl: "http://100.64.1.4:3773" },
      { kind: "tailnet", httpBaseUrl: "https://desk.tail.ts.net:8443/" },
    ],
  } as const;
  expect(privatePairingAddress(advertised)).toBe("https://desk.tail.ts.net:8443");
  expect(privatePairingAddress({ ...advertised, isPrimary: false })).toBeNull();
  const desktop = {
    ...browser,
    hasDesktopBridge: true,
    desktopNetworkAccess: {
      mode: "local-only",
      endpointUrl: "http://127.0.0.1:3773",
      advertisedEndpoints: [
        {
          id: "tailscale-magicdns:desk.tail.ts.net",
          label: "Tailscale HTTPS",
          provider: {
            id: "tailscale",
            label: "Tailscale",
            kind: "private-network",
            isAddon: false,
          },
          httpBaseUrl: "https://desk.tail.ts.net:8443/",
          wsBaseUrl: "wss://desk.tail.ts.net:8443/",
          reachability: "private-network",
          compatibility: { hostedHttpsApp: "compatible", desktopApp: "compatible" },
          source: "desktop-addon",
          status: "available",
        },
      ],
    },
    currentHref: "https://other.tail.ts.net/welcome",
  } as const;
  expect(privatePairingAddress(desktop)).toBe("https://desk.tail.ts.net:8443");
  expect(privatePairingAddress({ ...desktop, desktopNetworkAccess: null })).toBeNull();
  expect(
    privatePairingAddress({ ...browser, currentHref: "https://desk.tail.ts.net/welcome" }),
  ).toBe("https://desk.tail.ts.net");
  expect(
    privatePairingAddress({
      ...browser,
      currentHref: "https://desk.tail.ts.net/welcome",
      directEndpoints: [advertised.directEndpoints[0]],
    }),
  ).toBe("https://desk.tail.ts.net");
  for (const currentHref of [
    "http://127.0.0.1:3773",
    "https://public.example.com",
    "t3code://app",
  ]) {
    expect(privatePairingAddress({ ...browser, currentHref })).toBeNull();
  }
});
