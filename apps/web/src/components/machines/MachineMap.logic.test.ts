import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
  type ConnectionCatalogEntry,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveLatestThreadForProject,
  resolveMachineLinkKind,
  resolveMachineSummaryCounts,
  resolveMapWindow,
  resolveNextAction,
  roundedIsoPath,
} from "./MachineMap.logic";
import type { Machine } from "./types";

function makeMachine(
  id: string,
  options: {
    readonly label?: string;
    readonly primary?: boolean;
    readonly connected?: boolean;
    readonly enabled?: boolean;
    readonly phase?: EnvironmentConnectionPresentation["phase"];
    readonly awaitingApproval?: true;
    readonly route?: string;
    readonly target?: ConnectionCatalogEntry["target"];
    readonly httpBaseUrl?: string;
    readonly projectIds?: readonly string[];
    readonly threadProjectIds?: readonly string[];
  } = {},
): Machine {
  const envId = EnvironmentId.make(id);
  const label = options.label ?? id;
  const target =
    options.target ??
    new PrimaryConnectionTarget({
      environmentId: envId,
      label,
      httpBaseUrl: options.httpBaseUrl ?? "http://127.0.0.1:3773",
      wsBaseUrl: (options.httpBaseUrl ?? "http://127.0.0.1:3773").replace(/^http/, "ws"),
    });
  const profile =
    target._tag === "BearerConnectionTarget"
      ? Option.some(
          new BearerConnectionProfile({
            connectionId: target.connectionId,
            environmentId: envId,
            label,
            httpBaseUrl: options.httpBaseUrl ?? "https://host.example.test",
            wsBaseUrl: (options.httpBaseUrl ?? "https://host.example.test").replace(/^http/, "ws"),
          }),
        )
      : Option.none();
  const projects = (options.projectIds ?? []).map((pid) => ({
    environmentId: envId,
    id: ProjectId.make(pid),
    title: pid,
    workspaceRoot: `/work/${pid}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z" as never,
    updatedAt: "2026-01-01T00:00:00.000Z" as never,
  }));
  const threads = (options.threadProjectIds ?? []).map((pid, idx) => ({
    environmentId: envId,
    id: `t-${id}-${idx}` as never,
    projectId: ProjectId.make(pid),
    title: `Thread ${idx}`,
  })) as unknown as Machine["threads"];

  return {
    id: envId,
    label,
    platform: "macOS",
    kind: "laptop",
    primary: options.primary ?? false,
    connected: options.connected ?? true,
    route: options.route ?? "This device",
    running: 0,
    projects,
    threads,
    environment: {
      environmentId: envId,
      label,
      displayUrl: options.httpBaseUrl ?? null,
      relayManaged: target._tag === "RelayConnectionTarget",
      pinned: false,
      entry: {
        target,
        profile,
        enabled: options.enabled ?? true,
      },
      connection: {
        phase: options.phase ?? (options.connected === false ? "offline" : "connected"),
        error: null,
        traceId: null,
        ...(options.awaitingApproval ? { awaitingApproval: true as const } : {}),
      },
      serverConfig: null,
      refusedRouteIds: [],
    },
  };
}

describe("MachineMap.logic", () => {
  it.each([
    ["disabled overrides connected", { connected: true, enabled: false }, "off"],
    [
      "awaiting approval is pending",
      { connected: false, phase: "reconnecting" as const, awaitingApproval: true as const },
      "pending",
    ],
    ["connecting is pending", { connected: false, phase: "connecting" as const }, "pending"],
    [
      "ssh route target",
      {
        connected: true,
        route: "SSH dev@box",
        target: new SshConnectionTarget({
          environmentId: EnvironmentId.make("ssh-box"),
          label: "Box",
          connectionId: "c-1",
        }),
      },
      "ssh",
    ],
    [
      "active SSH label on alternate route",
      {
        connected: true,
        route: "SSH build.local",
        target: new BearerConnectionTarget({
          environmentId: EnvironmentId.make("b-box"),
          label: "Build",
          connectionId: "c-2",
        }),
      },
      "ssh",
    ],
    [
      "relay connected is ok",
      {
        connected: true,
        route: "Hosted relay",
        target: new RelayConnectionTarget({
          environmentId: EnvironmentId.make("r-box"),
          label: "Remote",
        }),
      },
      "ok",
    ],
    ["error is off", { connected: false, phase: "error" as const }, "off"],
  ])("resolveMachineLinkKind: %s", (_name, opts, expected) => {
    expect(resolveMachineLinkKind(makeMachine("m", opts))).toBe(expected);
  });

  it("resolveMapWindow handles single host, 2-4 hosts, and >4 paging around selection", () => {
    const m1 = makeMachine("m1", { primary: true });
    const single = resolveMapWindow([m1], m1, m1.id, null);
    expect(single.visible.map((m) => m.id)).toEqual([m1.id]);
    expect(single.showInviteSlot).toBe(true);
    expect(single.hiddenCount).toBe(0);

    const m2 = makeMachine("m2");
    const m3 = makeMachine("m3");
    const m4 = makeMachine("m4");
    const m5 = makeMachine("m5");
    const m6 = makeMachine("m6");

    const quad = resolveMapWindow([m1, m2, m3, m4], m1, m3.id, null);
    expect(quad.showInviteSlot).toBe(false);
    expect(quad.totalPages).toBe(1);
    expect(quad.visible.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id, m4.id]);

    const pagedToSelected = resolveMapWindow([m1, m2, m3, m4, m5, m6], m1, m6.id, null);
    expect(pagedToSelected.totalPages).toBe(2);
    expect(pagedToSelected.pageIndex).toBe(1);
    expect(pagedToSelected.visible.map((m) => m.id)).toEqual([m1.id, m5.id, m6.id]);
    expect(pagedToSelected.hiddenCount).toBe(3);

    const wrappedBack = resolveMapWindow([m1, m2, m3, m4, m5, m6], m1, m6.id, -1);
    expect(wrappedBack.pageIndex).toBe(1);
  });

  it("resolveNextAction keeps a pair affordance reachable in every state", () => {
    const cases: readonly Machine[] = [
      makeMachine("single", { connected: true, projectIds: ["p1"] }),
      makeMachine("disabled", { enabled: false, connected: false }),
      makeMachine("approval", {
        connected: false,
        phase: "reconnecting",
        awaitingApproval: true,
      }),
      makeMachine("err", { connected: false, phase: "error" }),
      makeMachine("ok-proj", { connected: true, projectIds: ["p1"] }),
      makeMachine("ok-empty", { connected: true }),
      makeMachine("off", { connected: false }),
    ];

    expect(resolveNextAction(cases[0]!, 1).primary).toBe("pair");
    expect(resolveNextAction(cases[1]!, 2).primary).toBe("settings");
    expect(resolveNextAction(cases[2]!, 2).primary).toBe("routes");
    expect(resolveNextAction(cases[4]!, 2).primary).toBe("open-project");
    expect(resolveNextAction(cases[5]!, 2).primary).toBe("add-route");

    for (const [index, entry] of cases.entries()) {
      const plan = resolveNextAction(entry, index === 0 ? 1 : 2);
      expect([plan.primary, ...plan.secondary]).toContain("pair");
    }
  });

  it("computes honest summary counts, latest project thread, and safe iso paths", () => {
    const m1 = makeMachine("m1", {
      primary: true,
      connected: true,
      projectIds: ["p1", "p2"],
      threadProjectIds: ["p2", "p1"],
    });
    const m2 = makeMachine("m2", {
      connected: true,
      route: "SSH host",
      target: new SshConnectionTarget({
        environmentId: EnvironmentId.make("m2"),
        label: "M2",
        connectionId: "ssh-2",
      }),
    });
    const m3 = makeMachine("m3", {
      connected: false,
      phase: "reconnecting",
      awaitingApproval: true,
    });
    const m4 = makeMachine("m4", { connected: false, enabled: false });

    expect(resolveMachineSummaryCounts([m1, m2, m3, m4])).toEqual({
      total: 4,
      connected: 1,
      ssh: 1,
      pending: 1,
      offline: 1,
      disabled: 1,
      awaitingApproval: 1,
    });
    expect(resolveLatestThreadForProject(m1, ProjectId.make("p1"))?.id).toBe("t-m1-1");
    expect(resolveLatestThreadForProject(m1, ProjectId.make("missing"))).toBeUndefined();
    expect(roundedIsoPath([])).toBe("");
    expect(
      roundedIsoPath([
        [0, 0],
        [10, 0],
        [10, 10],
      ]),
    ).toContain("Q");
  });
});
