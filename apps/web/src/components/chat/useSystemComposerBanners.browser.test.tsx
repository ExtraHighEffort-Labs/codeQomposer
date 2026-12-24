import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { type AuthSessionState, EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { useConnectionNotice } from "../../hooks/useEnvironmentDisconnectDelay";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useSystemComposerBanners } from "./useSystemComposerBanners";

vi.mock("../settings/ConnectionDiagnosisDetails", () => ({
  ConnectionDiagnosisHeadline: () => null,
}));

const target = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("test-primary"),
  label: "Studio",
  httpBaseUrl: "https://studio.example.test",
  wsBaseUrl: "wss://studio.example.test",
});

function Notices({ phase }: { phase: "offline" | "reconnecting" | "connected" }) {
  const environment: EnvironmentPresentation = {
    environmentId: target.environmentId,
    label: target.label,
    displayUrl: target.httpBaseUrl,
    relayManaged: false,
    entry: { target, profile: Option.none(), enabled: true },
    connection: { phase, error: null, traceId: null },
    refusedRouteIds: [],
    pinned: false,
    serverConfig: null,
  };
  const items = useSystemComposerBanners({
    connectionNotice: useConnectionNotice(environment),
    activeEnvironment: environment,
    activeEnvironmentUnavailable: phase !== "connected",
    activeEnvironmentUnavailableState: phase === "connected" ? null : environment,
    activeThreadEnvironmentId: target.environmentId,
    serverConfig: null,
    hasMultipleRegisteredEnvironments: false,
    automaticEnvironment: false,
    autoUpdateEnvironments: [],
  });
  return <ComposerBannerStack items={items} />;
}

it("distinguishes offline, rejected and read-only chat sessions through recovery", async () => {
  const reader: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    scopes: ["orchestration:read"],
  };
  const session = Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
    AsyncResult.waiting(AsyncResult.success(reader)),
  );
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  using _session = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(session);
  using _updates = vi
    .spyOn(serverEnvironment, "updateStateAtom")
    .mockReturnValue(Atom.make({ status: "idle" as const }));
  const ui = (phase: Parameters<typeof Notices>[0]["phase"]) => (
    <RegistryContext value={registry}>
      <Notices phase={phase} />
    </RegistryContext>
  );
  await using screen = await render(ui("offline"));
  await expect.element(screen.getByRole("button", { name: "Reconnect" })).toBeVisible();
  await expect.element(screen.getByRole("alert").getByText(/Your draft is saved/)).toBeVisible();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  await screen.rerender(ui("reconnecting"));
  await act(() => registry.set(session, AsyncResult.success({ ...reader, authenticated: false })));
  await expect
    .element(screen.getByRole("alert").getByText("Your session on Studio expired or was revoked."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reload app" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Retry now" })).not.toBeInTheDocument();

  await screen.rerender(ui("connected"));
  await act(() => registry.set(session, AsyncResult.success(reader)));
  await expect.element(screen.getByText("Studio is back online")).toBeVisible();
  await expect.element(screen.getByRole("status").getByText("Read-only chat")).toBeVisible();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await act(() =>
    registry.set(
      session,
      AsyncResult.success<AuthSessionState>({ ...reader, scopes: ["orchestration:operate"] }),
    ),
  );
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});
