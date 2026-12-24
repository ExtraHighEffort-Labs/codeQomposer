import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyProviderObservation,
  EMPTY_USAGE_OBSERVATION_ENV_STATE,
  getInstanceObservations,
  hasMatchingObservationIdentity,
  MAX_ALERTS_PER_INSTANCE,
  MAX_INSTANCES_PER_ENV,
  MAX_SAMPLES_PER_INSTANCE,
  MAX_SAMPLES_PER_WINDOW,
  readEnvironmentObservations,
  removeEnvironmentObservations,
  toggleUsageObservationSettingInState,
  usageObservationsStorageKey,
  writeEnvironmentObservations,
  type UsageObservationEnvState,
  type UsageObservationStorageLike,
} from "./usageObservations.logic";

const BASE_TIME = Date.parse("2026-12-18T18:00:00.000Z");

function isoAt(offsetMs: number): string {
  return new Date(BASE_TIME + offsetMs).toISOString();
}

function makeProvider(overrides: {
  instanceId?: string;
  email?: string;
  profileId?: string;
  workspaceId?: string;
  endpoint?: string;
  authStatus?: ServerProvider["auth"]["status"];
  credentialFingerprint?: string;
  enabled?: boolean;
  installed?: boolean;
  availability?: ServerProvider["availability"];
  checkedAtOffsetMs?: number;
  unavailable?: "unsupported" | "probeFailed";
  windows?: NonNullable<ServerProvider["usageLimits"]>["windows"];
  omitLimits?: boolean;
}): ServerProvider {
  const checkedAt = isoAt(overrides.checkedAtOffsetMs ?? 0);
  return {
    instanceId: ProviderInstanceId.make(overrides.instanceId ?? "claude-work"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Work Account",
    enabled: overrides.enabled ?? true,
    installed: overrides.installed ?? true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: overrides.authStatus ?? "authenticated",
      ...(overrides.email !== undefined ? { email: overrides.email } : {}),
      ...(overrides.profileId !== undefined ? { profileId: overrides.profileId } : {}),
      ...(overrides.workspaceId !== undefined ? { workspaceId: overrides.workspaceId } : {}),
      ...(overrides.endpoint !== undefined ? { endpoint: overrides.endpoint } : {}),
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...(overrides.omitLimits
      ? {}
      : {
          usageLimits: {
            checkedAt,
            windows: overrides.windows ?? [
              {
                id: "five_hour",
                kind: "session",
                label: "5-hour",
                usedPercent: 40,
                resetsAt: isoAt(3 * 60 * 60_000),
              },
            ],
            ...(overrides.credentialFingerprint !== undefined
              ? { credentialFingerprint: overrides.credentialFingerprint }
              : {}),
            ...(overrides.unavailable !== undefined
              ? { unavailable: { reason: overrides.unavailable } }
              : {}),
          },
        }),
  };
}

function enableAllSettings(
  state: UsageObservationEnvState,
  instanceId: string,
  nowMs: number,
): UsageObservationEnvState {
  let next = toggleUsageObservationSettingInState(state, instanceId, "session", nowMs);
  next = toggleUsageObservationSettingInState(next, instanceId, "weekly", nowMs);
  return toggleUsageObservationSettingInState(next, instanceId, "reset", nowMs);
}

describe("usageObservations.logic", () => {
  it("keeps toasts opt-in and only fires on threshold crossings after an initial baseline", () => {
    const id = "claude-work";
    // Already above threshold on first sighting without emitting a toast.
    const highFirst = makeProvider({
      email: "user@example.com",
      windows: [
        { id: "five_hour", kind: "session", label: "5-hour", usedPercent: 97 },
        { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 85 },
      ],
    });
    const enabled = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    const first = applyProviderObservation(enabled, id, highFirst, BASE_TIME);
    expect(first.events).toEqual([]);
    expect(getInstanceObservations(first.state, id).samples).toHaveLength(2);

    // Disabled toggles still record samples and suppress alerts.
    const defaultOff = applyProviderObservation(
      EMPTY_USAGE_OBSERVATION_ENV_STATE,
      id,
      makeProvider({
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 90 }],
      }),
      BASE_TIME,
    );
    const crossedOff = applyProviderObservation(
      defaultOff.state,
      id,
      makeProvider({
        checkedAtOffsetMs: 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 96 }],
      }),
      BASE_TIME + 60_000,
    );
    expect(crossedOff.events).toEqual([]);
    expect(getInstanceObservations(crossedOff.state, id).alerts).toEqual([]);
    expect(getInstanceObservations(crossedOff.state, id).samples).toHaveLength(2);

    // Turning the toggle on while already above threshold does not retroactively alert.
    const toggledOnLate = toggleUsageObservationSettingInState(
      crossedOff.state,
      id,
      "session",
      BASE_TIME + 120_000,
    );
    const stillHigh = applyProviderObservation(
      toggledOnLate,
      id,
      makeProvider({
        checkedAtOffsetMs: 120_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 98 }],
      }),
      BASE_TIME + 120_000,
    );
    expect(stillHigh.events).toEqual([]);

    // Dropping below threshold and crossing again triggers session (95%) and weekly (80%) alerts once each.
    let state = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    state = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 0,
        windows: [
          { id: "five_hour", kind: "session", label: "5-hour", usedPercent: 94 },
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 79 },
        ],
      }),
      BASE_TIME,
    ).state;
    const crossed = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 60_000,
        windows: [
          { id: "five_hour", kind: "session", label: "5-hour", usedPercent: 95 },
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 80 },
        ],
      }),
      BASE_TIME + 60_000,
    );
    expect(crossed.events).toEqual([
      {
        at: BASE_TIME + 60_000,
        kind: "session_threshold",
        windowId: "five_hour",
        windowKind: "session",
        usedPercent: 95,
      },
      {
        at: BASE_TIME + 60_000,
        kind: "weekly_threshold",
        windowId: "seven_day",
        windowKind: "weekly",
        usedPercent: 80,
      },
    ]);
    const repeat = applyProviderObservation(
      crossed.state,
      id,
      makeProvider({
        checkedAtOffsetMs: 120_000,
        windows: [
          { id: "five_hour", kind: "session", label: "5-hour", usedPercent: 96 },
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 82 },
        ],
      }),
      BASE_TIME + 120_000,
    );
    expect(repeat.events).toEqual([]);
  });

  it("detects reported resets from clock advance or sharp drop without treating small jitter as a reset", () => {
    const id = "claude-work";
    let state = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    state = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 0,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 96,
            resetsAt: isoAt(30 * 60_000),
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 84,
            resetsAt: isoAt(24 * 60 * 60_000),
          },
        ],
      }),
      BASE_TIME,
    ).state;

    // Small drop without clock change is jitter, not a reset.
    const jitter = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 60_000,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 91,
            resetsAt: isoAt(30 * 60_000),
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 82,
            resetsAt: isoAt(24 * 60 * 60_000),
          },
        ],
      }),
      BASE_TIME + 60_000,
    );
    expect(jitter.events).toEqual([]);

    // Forward reset clock + drop triggers reset; large drop with unchanged clock also triggers reset.
    const reset = applyProviderObservation(
      jitter.state,
      id,
      makeProvider({
        checkedAtOffsetMs: 120_000,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 0,
            resetsAt: isoAt(5 * 60 * 60_000),
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 10,
            resetsAt: isoAt(24 * 60 * 60_000),
          },
        ],
      }),
      BASE_TIME + 120_000,
    );
    expect(reset.events.map((event) => [event.kind, event.windowId])).toEqual([
      ["reset", "five_hour"],
      ["reset", "seven_day"],
    ]);
  });

  it("ignores stale, out-of-order, future-skewed, and unavailable readings and skips stale baselines", () => {
    const id = "claude-work";
    let state = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    state = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 0,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 50 }],
      }),
      BASE_TIME,
    ).state;

    // Stale incoming reading (> 15 min old).
    const stale = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: -16 * 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 99 }],
      }),
      BASE_TIME,
    );
    expect(stale.changed).toBe(false);
    expect(stale.events).toEqual([]);

    // Far-future reading (> 5 min ahead).
    const future = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 6 * 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 99 }],
      }),
      BASE_TIME,
    );
    expect(future.changed).toBe(false);

    // Unavailable reading with retained bars.
    const unavailable = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 60_000,
        unavailable: "probeFailed",
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 99 }],
      }),
      BASE_TIME + 60_000,
    );
    expect(unavailable.changed).toBe(false);

    // Fresh reading arriving after a stale baseline (> 1 hour gap) records sample without firing an alert.
    const afterGap = applyProviderObservation(
      state,
      id,
      makeProvider({
        checkedAtOffsetMs: 61 * 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 96 }],
      }),
      BASE_TIME + 61 * 60_000,
    );
    expect(afterGap.events).toEqual([]);
    expect(getInstanceObservations(afterGap.state, id).samples).toHaveLength(2);

    // Out-of-order reading older than the latest baseline is ignored.
    const outOfOrder = applyProviderObservation(
      afterGap.state,
      id,
      makeProvider({
        checkedAtOffsetMs: 59 * 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 10 }],
      }),
      BASE_TIME + 61 * 60_000,
    );
    expect(outOfOrder.changed).toBe(false);
  });

  it("clears history on credential changes and sign-out while preserving settings and keeping PII out of storage", () => {
    const id = "claude-work";
    const secretEmail = "private.person@example.com";
    const secretFingerprint = "raw-fingerprint-secret-123";
    let state = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    const firstProvider = makeProvider({
      email: secretEmail,
      credentialFingerprint: secretFingerprint,
      checkedAtOffsetMs: 0,
      windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 50 }],
    });
    state = applyProviderObservation(state, id, firstProvider, BASE_TIME).state;

    const map = new Map<string, string>();
    const storage: UsageObservationStorageLike = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
    };
    writeEnvironmentObservations(storage, "env-1", state);
    const serialized = map.get(usageObservationsStorageKey("env-1")) ?? "";
    expect(serialized).not.toContain(secretEmail);
    expect(serialized).not.toContain(secretFingerprint);
    expect(serialized).not.toContain("Work Account");

    // Probe failure without credentialFingerprint does not clear existing history.
    const probeFailed = makeProvider({
      email: secretEmail,
      unavailable: "probeFailed",
      checkedAtOffsetMs: 60_000,
    });
    expect(applyProviderObservation(state, id, probeFailed, BASE_TIME + 60_000).changed).toBe(
      false,
    );
    expect(hasMatchingObservationIdentity(getInstanceObservations(state, id), probeFailed)).toBe(
      true,
    );

    // Rotated credential fingerprint clears old history without emitting a false reset.
    const rotated = makeProvider({
      email: secretEmail,
      credentialFingerprint: "raw-fingerprint-secret-456",
      checkedAtOffsetMs: 60_000,
      windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 0 }],
    });
    expect(hasMatchingObservationIdentity(getInstanceObservations(state, id), rotated)).toBe(false);
    const afterRotate = applyProviderObservation(state, id, rotated, BASE_TIME + 60_000);
    expect(afterRotate.events).toEqual([]);
    const rotatedInstance = getInstanceObservations(afterRotate.state, id);
    expect(rotatedInstance.settings).toEqual({ session: true, weekly: true, reset: true });
    expect(rotatedInstance.samples).toEqual([
      {
        at: BASE_TIME + 60_000,
        windowId: "five_hour",
        resetsAt: null,
        usedPercent: 0,
      },
    ]);

    // Email change with omitted limits clears history immediately.
    const switchedEmail = makeProvider({
      email: "other@example.com",
      omitLimits: true,
    });
    const afterSwitch = applyProviderObservation(
      afterRotate.state,
      id,
      switchedEmail,
      BASE_TIME + 120_000,
    );
    expect(afterSwitch.changed).toBe(true);
    expect(getInstanceObservations(afterSwitch.state, id).samples).toEqual([]);
    expect(getInstanceObservations(afterSwitch.state, id).settings.session).toBe(true);

    // Sign-out clears any stored history.
    const signedOut = applyProviderObservation(
      afterRotate.state,
      id,
      makeProvider({ authStatus: "unauthenticated", omitLimits: true }),
      BASE_TIME + 120_000,
    );
    expect(signedOut.changed).toBe(true);
    expect(getInstanceObservations(signedOut.state, id).samples).toEqual([]);
    expect(getInstanceObservations(signedOut.state, id).settings.reset).toBe(true);

    // The status cached before a restart has no reading and no Claude organization id.
    const organized = applyProviderObservation(
      afterRotate.state,
      id,
      makeProvider({ email: secretEmail, workspaceId: "org-a", checkedAtOffsetMs: 120_000 }),
      BASE_TIME + 120_000,
    ).state;
    const cached = {
      ...makeProvider({ email: secretEmail, omitLimits: true }),
      modelsIncomplete: true,
    };
    expect(applyProviderObservation(organized, id, cached, BASE_TIME + 180_000).changed).toBe(
      false,
    );
  });

  it("handles missing, corrupt, and throwing storage without throwing", () => {
    expect(readEnvironmentObservations(null, "env-1")).toEqual(EMPTY_USAGE_OBSERVATION_ENV_STATE);
    writeEnvironmentObservations(null, "env-1", EMPTY_USAGE_OBSERVATION_ENV_STATE);
    removeEnvironmentObservations(null, "env-1");

    const corruptStorage: UsageObservationStorageLike = {
      getItem: () => "{not valid json",
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(readEnvironmentObservations(corruptStorage, "env-1")).toEqual(
      EMPTY_USAGE_OBSERVATION_ENV_STATE,
    );
    expect(() =>
      writeEnvironmentObservations(corruptStorage, "env-1", EMPTY_USAGE_OBSERVATION_ENV_STATE),
    ).not.toThrow();
    expect(() => removeEnvironmentObservations(corruptStorage, "env-1")).not.toThrow();
  });

  it("bounds samples, alerts, and instances and deduplicates unchanged rapid readings", () => {
    const id = "multi";
    let state = enableAllSettings(EMPTY_USAGE_OBSERVATION_ENV_STATE, id, BASE_TIME);
    const first = applyProviderObservation(
      state,
      id,
      makeProvider({
        instanceId: id,
        checkedAtOffsetMs: 0,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 40 }],
      }),
      BASE_TIME,
    );
    state = first.state;

    // Unchanged value inside 15 min is skipped as a duplicate sample.
    const dup = applyProviderObservation(
      state,
      id,
      makeProvider({
        instanceId: id,
        checkedAtOffsetMs: 5 * 60_000,
        windows: [{ id: "five_hour", kind: "session", label: "5-hour", usedPercent: 40 }],
      }),
      BASE_TIME + 5 * 60_000,
    );
    expect(getInstanceObservations(dup.state, id).samples).toHaveLength(1);
    state = dup.state;

    for (let i = 1; i <= MAX_SAMPLES_PER_WINDOW + 10; i += 1) {
      const offsetMs = 10_000 + i * 1_000;
      const pct = i % 2 === 0 ? 96 : 10;
      state = applyProviderObservation(
        state,
        id,
        makeProvider({
          instanceId: id,
          checkedAtOffsetMs: offsetMs,
          windows: [
            { id: "five_hour", kind: "session", label: "5-hour", usedPercent: pct },
            { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: i % 100 },
            { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: (i * 3) % 100 },
          ],
        }),
        BASE_TIME + offsetMs,
      ).state;
    }

    const bounded = getInstanceObservations(state, id);
    expect(bounded.samples.length).toBeLessThanOrEqual(MAX_SAMPLES_PER_INSTANCE);
    expect(
      bounded.samples.filter((sample) => sample.windowId === "five_hour").length,
    ).toBeLessThanOrEqual(MAX_SAMPLES_PER_WINDOW);
    expect(bounded.alerts.length).toBeLessThanOrEqual(MAX_ALERTS_PER_INSTANCE);

    for (let i = 0; i < MAX_INSTANCES_PER_ENV + 5; i += 1) {
      state = applyProviderObservation(
        state,
        `inst-${i}`,
        makeProvider({ instanceId: `inst-${i}`, checkedAtOffsetMs: 1_000 + i * 100 }),
        BASE_TIME + 100_000,
      ).state;
    }
    expect(Object.keys(state.instances).length).toBe(MAX_INSTANCES_PER_ENV);
    // Opted-in settings are retained over default instances during eviction.
    expect(Object.hasOwn(state.instances, id)).toBe(true);
  });
});
