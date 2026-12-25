import type { ProviderInstallState } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

/** `detail` is shown to the user: say what happened and what to do next, never a URL or token. */
export class ProviderInstallationError extends Schema.TaggedError<ProviderInstallationError>()(
  "ProviderInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** The install counterpart of `ProviderAuthController`. */
export interface ProviderInstallationController {
  readonly state: Effect.Effect<ProviderInstallState>;
  /**
   * Installs what is missing or outdated, and returns as soon as the work is running. Parts that
   * still work are kept.
   */
  readonly start: Effect.Effect<ProviderInstallState, ProviderInstallationError>;
  /** `start`, but gets a fresh copy of everything codeQomposer installed. */
  readonly reinstall?: Effect.Effect<ProviderInstallState, ProviderInstallationError>;
  /**
   * Set when an instance may name its own executable and still install: `start` and `reinstall`
   * then get only the parts that its own paths leave out.
   */
  readonly installsAroundCustomPaths?: boolean;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, ProviderInstallationError>;
  /** The current state, then every change. */
  readonly changes: Stream.Stream<ProviderInstallState>;
  /** Quiet and rate limited. A newer release shows as `version` differing from `installedVersion`. */
  readonly checkForUpdate: Effect.Effect<void>;
  /** Refuses when one of `protectedPaths` is inside the managed folder. */
  readonly remove?: (
    protectedPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, ProviderInstallationError>;
}
