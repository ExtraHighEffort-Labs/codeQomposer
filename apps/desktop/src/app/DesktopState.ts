import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { DatabaseMigrationProgress } from "@t3tools/contracts";

import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";

/** Startup health of the primary local backend, read by the startup recovery window. */
export type PrimaryBackendStartup =
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Ready" }
  | ({ readonly _tag: "Failing" } & BackendStartupFailure);

export class DesktopState extends Context.Service<
  DesktopState,
  {
    readonly backendReady: Ref.Ref<boolean>;
    readonly quitting: Ref.Ref<boolean>;
    // A plain quit destroyed every window and waits on shutdown; no restart or install owns the exit.
    readonly quitClosedWindows: Ref.Ref<boolean>;
    // Set by DesktopUpdates.configure, which runs before the first backend start.
    readonly canInstallUpdates: Ref.Ref<boolean>;
    readonly primaryBackendStartup: SubscriptionRef.SubscriptionRef<PrimaryBackendStartup>;
    /** Links handed to the app that wait for a window to open them, such as during a failed start. */
    readonly waitingLinks: SubscriptionRef.SubscriptionRef<number>;
    /**
     * Set once the person opens the app from startup recovery while this computer's server still
     * fails; never cleared in this run. A window loaded before the server starts runs without it.
     */
    readonly openedWithoutBackend: Ref.Ref<boolean>;
    readonly databaseMigrationProgress: Ref.Ref<DatabaseMigrationProgress | null>;
  }
>()("@t3tools/desktop/app/DesktopState") {}

const make = Effect.all({
  backendReady: Ref.make(false),
  quitting: Ref.make(false),
  quitClosedWindows: Ref.make(false),
  canInstallUpdates: Ref.make(false),
  primaryBackendStartup: SubscriptionRef.make<PrimaryBackendStartup>({ _tag: "Starting" }),
  waitingLinks: SubscriptionRef.make(0),
  openedWithoutBackend: Ref.make(false),
  databaseMigrationProgress: Ref.make<DatabaseMigrationProgress | null>(null),
});

/** Whether a window loading now must run without this computer's server. */
export const runsWithoutBackend = Effect.gen(function* () {
  const { openedWithoutBackend, primaryBackendStartup } = yield* DesktopState;
  if (!(yield* Ref.get(openedWithoutBackend))) return false;
  return (yield* SubscriptionRef.get(primaryBackendStartup))._tag !== "Ready";
});

export const layer = Layer.effect(DesktopState, make);
