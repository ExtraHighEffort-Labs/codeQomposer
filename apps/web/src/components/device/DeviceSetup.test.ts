import type { DeviceServiceState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deviceHubReadiness, platformSetupStatus } from "./DeviceSetup";

const deviceState = (overrides: Partial<DeviceServiceState> = {}): DeviceServiceState => ({
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "This machine",
      hubInstalled: false,
      agentDeviceInstalled: false,
      platforms: [
        { platform: "ios", available: true },
        { platform: "android", available: true },
      ],
    },
  ],
  hostStatus: "ready",
  hostStatuses: {},
  devices: [],
  sessions: [],
  onboardingCompleted: false,
  agentAccessEnabled: false,
  hubBasePath: "/api/device-hub",
  revision: 0,
  ...overrides,
});

describe("device setup guidance", () => {
  it("requires a ready host and a listed device on that host for the requested platform", () => {
    const local = deviceState().hosts[0]!;
    const studio = {
      ...local,
      id: "studio",
      label: "Studio",
      kind: "ssh",
      platforms: [{ platform: "android", available: true }],
    } as const;
    const state = deviceState({
      hosts: [{ ...local, platforms: [{ platform: "ios", available: true }] }, studio],
      hostStatuses: { local: { status: "ready" } },
    });
    expect(platformSetupStatus(state, "android").ready).toBe(false);
    const pixel = {
      hostId: studio.id,
      id: "pixel",
      platform: "android",
      name: "Pixel",
      version: "15",
      booted: false,
      physical: false,
    } as const;
    const failed = {
      ...state,
      devices: [pixel],
      hostStatuses: { studio: { status: "failed" } },
    } as const;
    expect(platformSetupStatus(failed, "android").ready).toBe(false);
    const backup = { ...studio, id: "backup", label: "Backup" };
    const available = {
      ...failed,
      hosts: [...state.hosts, backup],
      hostStatuses: { ...failed.hostStatuses, backup: { status: "ready" } },
    } as const;
    expect(platformSetupStatus(available, "android").ready).toBe(false);
    const ready = platformSetupStatus(
      { ...available, devices: [{ ...pixel, hostId: backup.id }] },
      "android",
    );
    expect(ready.ready).toBe(true);
    expect(ready.message).toContain(backup.label);
    expect(
      platformSetupStatus(deviceState({ devices: [{ ...pixel, hostId: local.id }] }), "android")
        .ready,
    ).toBe(true);
  });

  it("counts a remote device host when this machine has no simulator tooling", () => {
    const state = deviceState({
      hostStatus: "idle",
      hostStatuses: { macmini: { status: "ready" } },
      hosts: [
        {
          ...deviceState().hosts[0]!,
          platforms: [
            { platform: "ios", available: false, reason: "Xcode was not found." },
            { platform: "android", available: false, reason: "Android SDK was not found." },
          ],
        },
        {
          id: "macmini",
          kind: "ssh",
          label: "Mac Mini",
          hubInstalled: true,
          agentDeviceInstalled: true,
          platforms: [
            { platform: "ios", available: true },
            { platform: "android", available: false, reason: "Android SDK was not found." },
          ],
        },
      ],
      devices: [
        {
          hostId: "macmini",
          id: "iphone",
          platform: "ios",
          name: "iPhone 16 Pro",
          version: "iOS 27.0",
          booted: true,
          physical: false,
        },
      ],
    });
    expect(deviceHubReadiness(state).ready).toBe(true);
    expect(platformSetupStatus(state, "ios")).toEqual({
      ready: true,
      message: "Xcode and iOS Simulator are available on Mac Mini.",
    });
    expect(platformSetupStatus(state, "android").ready).toBe(false);
  });
});
