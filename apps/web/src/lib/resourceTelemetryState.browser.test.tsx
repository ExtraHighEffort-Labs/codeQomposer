import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type ResourceTelemetryHistory,
  type ResourceTelemetrySnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const monitor = vi.hoisted(() => ({
  telemetry:
    vi.fn<
      (args: {
        environmentId: EnvironmentId;
      }) => Atom.Atom<AsyncResult.AsyncResult<ResourceTelemetrySnapshot, MonitorError>>
    >(),
  history:
    vi.fn<
      (args: {
        environmentId: EnvironmentId;
        input: { windowMs: number; bucketMs: number };
      }) => Atom.Atom<AsyncResult.AsyncResult<ResourceTelemetryHistory, MonitorError>>
    >(),
  retry: vi.fn(),
}));

vi.mock("../components/settings/settingsLayout", () => ({
  scrollToSettingsTarget: () => undefined,
  useSettingsSearchTarget: () => undefined,
  useSettingsSearchTargetId: () => null,
  SettingsSection: ({
    title,
    headerAction,
    children,
  }: {
    title: string;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section aria-label={title}>
      {headerAction}
      {children}
    </section>
  ),
}));

vi.mock("../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: "locale" }) => unknown) =>
    select({ timestampFormat: "locale" }),
}));
vi.mock("../state/environments", () => ({ usePrimaryEnvironment: () => null }));
vi.mock("../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock("../state/server", () => ({
  serverEnvironment: {
    resourceTelemetry: monitor.telemetry,
    resourceTelemetryHistory: monitor.history,
  },
}));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => monitor.retry }));

import {
  DiagnosticsHealth,
  ResourceUse,
} from "../components/settings/ResourceTelemetryDiagnostics";
import { DEFAULT_RESOURCE_PERIOD } from "../components/settings/ResourceTelemetryDiagnostics.logic";

class MonitorError extends Schema.TaggedError<MonitorError>()("MonitorError", {
  message: Schema.String,
}) {}

const environmentId = EnvironmentId.make("remote");
const startError = "The resource monitor is not available.";

function setup() {
  const readAt = DateTime.makeUnsafe(0);
  const aggregate = {
    processCount: 0,
    currentCpuPercent: 0,
    cpuTimeMs: 0,
    currentRssBytes: 0,
    peakRssBytes: 0,
    ioReadBytes: 0,
    ioWriteBytes: 0,
    ioReadBytesPerSecond: 0,
    ioWriteBytesPerSecond: 0,
    processStarts: 0,
    processExits: 0,
  };
  const source = {
    status: "healthy" as const,
    lastSampleAt: Option.some(readAt),
    lastError: Option.none<string>(),
  };
  const snapshot: ResourceTelemetrySnapshot = {
    readAt,
    sampleIntervalMs: 1000,
    processes: [],
    groups: { backend: aggregate, electron: aggregate, monitor: aggregate, allT3: aggregate },
    power: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: false,
      updatedAt: readAt,
    },
    speedLimitPercent: Option.none(),
    attribution: { readAt, entries: [] },
    health: {
      native: source,
      desktop: source,
      sidecarVersion: Option.none(),
      sidecarPid: Option.none(),
      restartCount: 1,
      collectionDurationMicros: 0,
      scannedProcessCount: 0,
      retainedProcessCount: 0,
      inaccessibleProcessCount: 0,
    },
  };
  const history: ResourceTelemetryHistory = {
    readAt,
    windowMs: 900000,
    bucketMs: 30000,
    sampleIntervalMs: 1000,
    retainedSampleCount: 0,
    buckets: [],
    topProcesses: [],
    health: snapshot.health,
  };
  let running = false;
  const telemetryQueries = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(
      Effect.suspend(() =>
        running ? Effect.succeed(snapshot) : Effect.fail(new MonitorError({ message: startError })),
      ),
    ).pipe(Atom.keepAlive),
  );
  monitor.telemetry.mockReset();
  monitor.telemetry.mockImplementation(({ environmentId }) => telemetryQueries(environmentId));
  monitor.history.mockReset();
  monitor.retry.mockReset();
  monitor.retry.mockImplementation(async () => {
    running = true;
    return AsyncResult.success({ accepted: true, snapshot });
  });
  const registry = AtomRegistry.make();
  return {
    registry,
    history,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("resource history", () => {
  const unread = [{ id: "resource-history", text: "The history could not be read." }];
  const health = (
    <DiagnosticsHealth
      environmentId={environmentId}
      environmentLabel="Remote"
      operations={null}
      isCheckingOperations={false}
      problems={unread}
    />
  );

  it("counts a history that cannot be read unless the monitor is the cause", async () => {
    using fixture = setup();
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>{health}</RegistryContext.Provider>,
    );
    await expect.element(screen.getByText(startError, { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("One thing needs a look");
    expect(screen.getByText("The history could not be read.").query()).toBeNull();

    await screen.getByRole("button", { name: "Retry monitor" }).click();

    await expect.element(screen.getByText("The history could not be read.")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("One thing needs a look");
  });

  it("shows a refresh somebody asked for until everything is read", async () => {
    using fixture = setup();
    let answer = () => {};
    let held = Promise.resolve();
    const hold = () => {
      held = new Promise((resolve) => {
        answer = resolve;
      });
    };
    const query = Atom.make(Effect.promise(() => held.then(() => fixture.history))).pipe(
      Atom.keepAlive,
    );
    monitor.history.mockImplementation(() => query);
    const onRefresh = vi.fn();
    const view = (isAlsoPending: boolean) => (
      <RegistryContext.Provider value={fixture.registry}>
        <ResourceUse
          environmentId={environmentId}
          period={DEFAULT_RESOURCE_PERIOD}
          onPeriodChange={() => {}}
          onRefresh={onRefresh}
          isAlsoPending={isAlsoPending}
        />
      </RegistryContext.Provider>
    );
    await using screen = await render(view(false));
    const button = screen.getByRole("button", { name: "Refresh resource history" });
    await expect.element(button).toBeEnabled();
    await expect.element(screen.getByText(/^Checked/)).toBeVisible();

    hold();
    await act(() => fixture.registry.refresh(query));
    expect(fixture.registry.get(query).waiting).toBe(true);
    await expect.element(button).toBeEnabled();
    await act(() => answer());

    hold();
    await button.click();
    expect(onRefresh).toHaveBeenCalledOnce();
    await expect.element(button).toBeDisabled();
    await screen.rerender(view(true));
    await act(() => answer());
    await vi.waitFor(() => expect(fixture.registry.get(query).waiting).toBe(false));
    await expect.element(button).toBeDisabled();
    await screen.rerender(view(false));
    await expect.element(button).toBeEnabled();
  });
});
