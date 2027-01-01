import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentRegistry,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentServers } from "@t3tools/client-runtime/state/server";
import {
  AuthOrchestrationReadScope,
  DEFAULT_SERVER_SETTINGS,
  type HeadroomEntry,
  HeadroomError,
  type HeadroomSnapshot,
  type ScopedThreadRef,
  type ServerConfig,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ConnectionDriver } from "../../../../../packages/client-runtime/src/connection/driver";
import {
  answerRpc,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import * as ConnectionPlatform from "../../connection/platform";
import {
  connectionAtomRuntime,
  WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS,
} from "../../connection/runtime";
import * as Runtime from "../../lib/runtime";
import { ToastProvider } from "../ui/toast";
import { ThreadHeadroom } from "./ThreadHeadroom";
import { useHeadroom } from "./useHeadroom";

const threadRef: ScopedThreadRef = {
  environmentId: ENVIRONMENT_ID,
  threadId: ThreadId.make("thread:build"),
};
const entry: HeadroomEntry = {
  id: "heavy:1",
  kind: "heavy",
  projectId: PROJECT_ID,
  threadId: threadRef.threadId,
  reason: "2 of 2 heavy jobs are running.",
};
// The line is one run of text, so its title has no element of its own.
const WAITING = `Waiting for resources · ${entry.reason}`;

const withHeadroom = (config: ServerConfig): ServerConfig => ({
  ...config,
  headroom: true,
  headroomControls: true,
});

/** The fake environment's connection, to a server that supports Headroom. */
const headroomDriver: ConnectionDriver["Service"] = {
  ...fakeDriver,
  preflight: () => Effect.succeed("ready" as const),
  connect: (target) =>
    fakeDriver.connect(target).pipe(
      Effect.map((lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, withHeadroom),
          subscribeServerConfig: (input) =>
            lease.session
              .subscribeServerConfig(input)
              .pipe(
                Stream.map((event) =>
                  event.type === "snapshot"
                    ? { ...event, config: withHeadroom(event.config) }
                    : event,
                ),
              ),
        },
      })),
    ),
};

/** The app's connection state with only the socket replaced, in a registry of its own. */
function connectedRegistry() {
  const connectPrimary = Layer.effectDiscard(
    Effect.gen(function* () {
      const environments = yield* EnvironmentRegistry.EnvironmentRegistry;
      yield* environments.start;
      yield* environments.reconcilePlatform([
        new PrimaryConnectionRegistration({
          target: new PrimaryConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "Render",
            httpBaseUrl: window.location.origin,
            wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
          }),
        }),
      ]);
    }),
  );
  const layer = connectPrimary.pipe(
    Layer.provideMerge(EnvironmentServers.layer(WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS)),
    Layer.provideMerge(
      EnvironmentRegistry.layer.pipe(
        Layer.provide(Layer.succeed(ConnectionDriver, headroomDriver)),
      ),
    ),
    Layer.provideMerge(ConnectionPlatform.layer),
    Layer.provideMerge(Runtime.layer),
  );
  const registry = AtomRegistry.make({ initialValues: [[connectionAtomRuntime.layer, layer]] });
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

/** Publish one wait, then let the test signal the grant. */
function answerWaits() {
  const granted = Deferred.makeUnsafe<HeadroomSnapshot>();
  const watched: Array<ThreadId> = [];
  const answer = answerRpc(
    WS_METHODS.headroomSubscribe,
    ({ threadId }: { readonly threadId: ThreadId }) =>
      Stream.suspend(() => {
        watched.push(threadId);
        return Stream.make({ entries: [entry] } satisfies HeadroomSnapshot).pipe(
          Stream.concat(Stream.fromEffect(Deferred.await(granted))),
          Stream.concat(Stream.never),
        );
      }).pipe(Stream.ensuring(Effect.sync(() => watched.splice(watched.indexOf(threadId), 1)))),
  );
  return {
    watched,
    grant: () => Deferred.doneUnsafe(granted, Effect.succeed({ entries: [] })),
    [Symbol.dispose]: () => answer[Symbol.dispose](),
  };
}

function Waits({ active }: { readonly active: boolean }) {
  return <ThreadHeadroom threadRef={threadRef} entries={useHeadroom(active ? threadRef : null)} />;
}

const waits = (registry: AtomRegistry.AtomRegistry, active = true) => (
  <RegistryContext.Provider value={registry}>
    <ToastProvider>
      <Waits active={active} />
    </ToastProvider>
  </RegistryContext.Provider>
);

it("says why work waits and lets it run now until the server starts it", async () => {
  using _environment = installFakeEnvironment([]);
  using server = answerWaits();
  const requests: Array<unknown> = [];
  const accepted = Deferred.makeUnsafe<void>();
  using _runNow = answerRpc(WS_METHODS.headroomRunNow, (input: unknown) =>
    Effect.suspend(() => {
      requests.push(input);
      return requests.length === 1
        ? Effect.fail(new HeadroomError({ message: "Already started." }))
        : Deferred.await(accepted);
    }),
  );
  using connection = connectedRegistry();
  await using screen = await render(waits(connection.registry));

  await expect.element(screen.getByText(WAITING)).toBeVisible();
  const runNow = screen.getByRole("button", { name: "Run now" });
  await userEvent.click(runNow);
  await expect.element(page.getByText("Could not run now").first()).toBeVisible();

  await userEvent.click(runNow);
  await expect.element(screen.getByRole("button", { name: "Starting…" })).toBeDisabled();
  const request = { threadId: threadRef.threadId, id: entry.id };
  expect(requests).toEqual([request, request]);

  Deferred.doneUnsafe(accepted, Effect.void);
  await expect.element(runNow).toBeEnabled();
  server.grant();
  await expect.element(screen.getByText(WAITING)).not.toBeInTheDocument();
});

it("changes the preset and pauses the limits from the wait, with a way back", async () => {
  using _environment = installFakeEnvironment([]);
  using _server = answerWaits();
  const patches: Array<unknown> = [];
  using _update = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { readonly patch: unknown }) =>
      Effect.sync(() => {
        patches.push(patch);
        return DEFAULT_SERVER_SETTINGS;
      }),
  );
  using connection = connectedRegistry();
  await using screen = await render(waits(connection.registry));

  const adjust = screen.getByRole("button", { name: "Adjust resource limits" });
  await userEvent.click(adjust);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^Performance/ }));
  await expect.poll(() => patches).toEqual([{ headroom: { preset: "performance" } }]);

  await expect.element(adjust).toBeEnabled();
  await userEvent.click(adjust);
  await userEvent.click(page.getByRole("menuitem", { name: "Pause resource limits" }));
  await userEvent.click(page.getByRole("button", { name: "Resume limits" }));
  await expect
    .poll(() => patches.slice(1))
    .toEqual([{ headroom: { enabled: false } }, { headroom: { enabled: true } }]);
});

it("hides Run now without permission and stops watching once nothing can wait", async () => {
  using _environment = installFakeEnvironment([], { scopes: [AuthOrchestrationReadScope] });
  using server = answerWaits();
  using connection = connectedRegistry();
  await using screen = await render(waits(connection.registry));

  await expect.element(screen.getByText(WAITING)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Run now" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Adjust resource limits" }))
    .not.toBeInTheDocument();
  expect(server.watched).toEqual([threadRef.threadId]);

  await screen.rerender(waits(connection.registry, false));
  await expect.element(screen.getByText(WAITING)).not.toBeInTheDocument();
  await vi.waitFor(() => expect(server.watched).toEqual([]));
});

it("folds several waits into one strip and runs them all in turn", async () => {
  using _environment = installFakeEnvironment([]);
  const requests: Array<string> = [];
  using _runNow = answerRpc(WS_METHODS.headroomRunNow, ({ id }: { readonly id: string }) =>
    Effect.suspend(() => {
      requests.push(id);
      return id === "heavy:2"
        ? Effect.fail(new HeadroomError({ message: "Needs more free memory" }))
        : Effect.void;
    }),
  );
  using connection = connectedRegistry();
  const entries = ["heavy:1", "heavy:2", "heavy:3"].map((id) => ({ ...entry, id }));
  await using screen = await render(
    <RegistryContext.Provider value={connection.registry}>
      <ToastProvider>
        <ThreadHeadroom threadRef={threadRef} entries={entries} />
      </ToastProvider>
    </RegistryContext.Provider>,
  );

  const strip = screen.getByRole("button", { name: `3 waiting for resources · ${entry.reason}` });
  await expect.element(strip).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("listitem")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Run all" }));
  await expect.element(page.getByText("1 of 3 could not run now").first()).toBeVisible();
  expect(requests).toEqual(["heavy:1", "heavy:2", "heavy:3"]);

  await userEvent.click(strip);
  await expect
    .element(screen.getByRole("button", { name: "3 waiting for resources" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => screen.getByRole("listitem").elements().length).toBe(3);
  await expect.element(screen.getByRole("button", { name: "Run now" }).first()).toBeVisible();
});
