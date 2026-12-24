import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type MachineBlock,
  resolveAutoRouteStatus,
  resolveDraftLocation,
  resolveLocationPanelOpen,
  resolveMachineBlock,
} from "./BranchToolbarLocation.logic";

const desktop = EnvironmentId.make("desktop");
const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");

const machines = (blocks: Record<string, MachineBlock | null>) =>
  Object.entries(blocks).map(([environmentId, block]) => ({
    environmentId: EnvironmentId.make(environmentId),
    block,
  }));

describe("resolveMachineBlock", () => {
  it.each([
    [undefined, "removed"],
    [{ phase: null, canOperate: true }, "removed"],
    [{ phase: "connecting", canOperate: false }, "connecting"],
    [{ phase: "reconnecting", canOperate: true }, "connecting"],
    [{ phase: "offline", canOperate: true }, "offline"],
    [{ phase: "available", canOperate: true }, "offline"],
    [{ phase: "error", canOperate: true }, "offline"],
    [{ phase: "unsupported", canOperate: true }, "offline"],
    [{ phase: "connected", canOperate: false }, "read-only"],
    [{ phase: "connected", canOperate: true }, null],
  ] as const)("%o blocks with %s", (facts, expected) => {
    expect(resolveMachineBlock(facts)).toBe(expected);
  });
});

describe("resolveAutoRouteStatus", () => {
  const base = {
    automaticEnvironment: true,
    loadBalancedEnvironmentId: null,
    pending: false,
    chosenEnvironmentId: null,
  };

  it("is absent for a manual choice", () => {
    expect(resolveAutoRouteStatus({ ...base, automaticEnvironment: false })).toBeNull();
  });

  it("is resolved only once the draft names the chosen machine", () => {
    expect(resolveAutoRouteStatus({ ...base, chosenEnvironmentId: laptop })).toBe("checking");
    expect(
      resolveAutoRouteStatus({
        ...base,
        chosenEnvironmentId: laptop,
        loadBalancedEnvironmentId: laptop,
      }),
    ).toBe("resolved");
  });

  it("reports no eligible machine as unavailable rather than still checking", () => {
    expect(resolveAutoRouteStatus({ ...base, pending: true })).toBe("checking");
    expect(resolveAutoRouteStatus(base)).toBe("unavailable");
  });
});

describe("resolveDraftLocation", () => {
  const ready = machines({ desktop: null, laptop: null, server: "offline" });

  it("names the switch target, never the machine the draft is leaving", () => {
    expect(
      resolveDraftLocation({
        environmentId: desktop,
        pendingEnvironmentId: laptop,
        auto: null,
        machines: ready,
        block: null,
        canChange: true,
      }),
    ).toEqual({ state: "switching", shownEnvironmentId: laptop, block: null, alternatives: [] });
  });

  it("is ready once the draft lands on the pending machine", () => {
    // Desktop → Laptop → Desktop: the draft is back on Desktop and the request names it.
    expect(
      resolveDraftLocation({
        environmentId: desktop,
        pendingEnvironmentId: desktop,
        auto: null,
        machines: ready,
        block: null,
        canChange: true,
      }).state,
    ).toBe("ready");
  });

  it("pauses Send with explicit alternatives when the chosen machine disconnects", () => {
    expect(
      resolveDraftLocation({
        environmentId: laptop,
        pendingEnvironmentId: null,
        auto: null,
        machines: machines({ desktop: null, laptop: "offline", server: "read-only" }),
        block: "offline",
        canChange: true,
      }),
    ).toEqual({
      state: "lost",
      shownEnvironmentId: laptop,
      block: "offline",
      alternatives: [desktop],
    });
  });

  it("treats a removed machine as lost even when it left the project's machine list", () => {
    const location = resolveDraftLocation({
      environmentId: server,
      pendingEnvironmentId: null,
      auto: null,
      machines: machines({ desktop: null, laptop: null }),
      block: "removed",
      canChange: true,
    });
    expect(location.state).toBe("lost");
    expect(location.alternatives).toEqual([desktop, laptop]);
  });

  it("offers no alternative where the machine cannot change", () => {
    expect(
      resolveDraftLocation({
        environmentId: laptop,
        pendingEnvironmentId: null,
        auto: null,
        machines: machines({ desktop: null, laptop: "offline" }),
        block: "offline",
        canChange: false,
      }).alternatives,
    ).toEqual([]);
  });

  it("waits while connecting instead of asking for another machine", () => {
    expect(
      resolveDraftLocation({
        environmentId: laptop,
        pendingEnvironmentId: null,
        auto: null,
        machines: machines({ desktop: null, laptop: "connecting" }),
        block: "connecting",
        canChange: true,
      }),
    ).toEqual({
      state: "connecting",
      shownEnvironmentId: laptop,
      block: "connecting",
      alternatives: [],
    });
  });

  it("holds Auto as checking, and asks for an explicit machine when it finds none", () => {
    const input = {
      environmentId: desktop,
      pendingEnvironmentId: null,
      machines: ready,
      block: null,
      canChange: true,
    };
    expect(resolveDraftLocation({ ...input, auto: "checking" }).state).toBe("checking");
    expect(resolveDraftLocation({ ...input, auto: "unavailable" })).toEqual({
      state: "unresolved",
      shownEnvironmentId: desktop,
      block: null,
      alternatives: [desktop, laptop],
    });
    expect(resolveDraftLocation({ ...input, auto: "resolved" }).state).toBe("ready");
  });
});

describe("resolveLocationPanelOpen", () => {
  it("opens for a new problem, and stays closed once dismissed until the problem changes", () => {
    const closedWhileReady = { key: "ready:desktop", open: false };
    expect(
      resolveLocationPanelOpen({ choice: closedWhileReady, key: "lost:laptop", attention: true }),
    ).toBe(true);
    const dismissed = { key: "lost:laptop", open: false };
    expect(
      resolveLocationPanelOpen({ choice: dismissed, key: "lost:laptop", attention: true }),
    ).toBe(false);
    expect(
      resolveLocationPanelOpen({ choice: dismissed, key: "lost:server", attention: true }),
    ).toBe(true);
  });

  it("keeps a panel the person opened through a switch, and starts closed without a problem", () => {
    const opened = { key: "ready:desktop", open: true };
    expect(
      resolveLocationPanelOpen({ choice: opened, key: "switching:laptop", attention: false }),
    ).toBe(true);
    expect(resolveLocationPanelOpen({ choice: null, key: "ready:desktop", attention: false })).toBe(
      false,
    );
  });
});
