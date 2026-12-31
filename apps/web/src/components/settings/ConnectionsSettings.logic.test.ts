import { EnvironmentId } from "@t3tools/contracts";
import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { ServerClientSessionRecord } from "~/environments/primary";
import {
  isServerNetworkAccessible,
  manualSshTargetProblems,
  remotePairingProblems,
  resolveAccessEnvironmentId,
  resolveCurrentOriginPairingUrl,
  resolveLocalVersionStatusLabel,
  selectQrEndpointOption,
  sharingSetupState,
  sortDesktopClientSessions,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("what keeps an environment from being added", () => {
  it.each([
    { host: "", username: "", port: "", fields: ["host"] },
    { host: "devbox", username: "", port: "", fields: [] },
    { host: "devbox", username: "", port: "65536", fields: ["port"] },
    { host: " ", username: "", port: "0", fields: ["host", "port"] },
    { host: "devbox:99999", username: "", port: "", fields: ["host"] },
    { host: "devbox:99999", username: "", port: "22", fields: [] },
    { host: "maria@", username: "", port: "x", fields: ["host", "port"] },
  ])("an SSH target of $host on port $port names $fields", ({ fields, ...input }) => {
    expect(Object.keys(manualSshTargetProblems(input))).toEqual(fields);
  });

  it.each([
    { host: "", pairingCode: "", fields: ["host", "pairingCode"] },
    { host: "devbox.example.com", pairingCode: " ", fields: ["pairingCode"] },
    { host: "", pairingCode: "ABCD", fields: ["host"] },
    { host: "devbox.example.com", pairingCode: "ABCD", fields: [] },
  ])("a pairing with $host and $pairingCode names $fields", ({ fields, ...input }) => {
    expect(Object.keys(remotePairingProblems(input))).toEqual(fields);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["http://127.0.0.2:3773/settings", null],
    ["http://[::ffff:127.0.0.1]:3773/settings", null],
    ["http://0.0.0.0:3773/settings", null],
    ["http://[::]:3773/settings", null],
    ["http://[::ffff:0.0.0.0]:3773/settings", null],
    ["http://t3.localhost:3773/settings/connections", null],
    ["http://t3.localhost.:3773/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

it("does not redirect access management to another host when a saved machine disappears", () => {
  const primary = EnvironmentId.make("primary");
  expect(
    resolveAccessEnvironmentId({
      primaryEnvironmentId: primary,
      environments: [{ environmentId: primary, connected: true }],
      selected: EnvironmentId.make("laptop"),
    }),
  ).toBeNull();
});

it("tells sharing that is off from sharing that is on without an address", () => {
  const off = { mode: "local-only", endpointUrl: null, tailscaleServeEnabled: false } as const;
  expect(sharingSetupState(null, [])).toBe("ready");
  expect(sharingSetupState(off, [])).toBe("off");
  expect(sharingSetupState({ ...off, tailscaleServeEnabled: true }, [])).toBe(
    "tailscale-unavailable",
  );
  expect(sharingSetupState({ ...off, mode: "network-accessible" }, [])).toBe("no-address");
  expect(
    sharingSetupState(
      { ...off, mode: "network-accessible", endpointUrl: "http://192.168.1.20:3873" },
      [],
    ),
  ).toBe("ready");
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});

describe("sortDesktopClientSessions", () => {
  it("puts the current session first, then connected ones, then newest issued", () => {
    const session = (sessionId: string, issuedAt: string, current = false, connected = false) =>
      ({ sessionId, issuedAt, current, connected }) as unknown as ServerClientSessionRecord;
    const sorted = sortDesktopClientSessions([
      session("old", "2026-01-01T00:00:00.000Z"),
      session("connected", "2026-01-02T00:00:00.000Z", false, true),
      session("new", "2026-01-03T00:00:00.000Z"),
      session("current", "2025-12-01T00:00:00.000Z", true),
    ]);
    expect(sorted.map((entry) => entry.sessionId)).toEqual(["current", "connected", "new", "old"]);
  });
});
