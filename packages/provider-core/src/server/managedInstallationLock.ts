import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { lock } from "proper-lockfile";

import { ProviderInstallationError } from "./installation.ts";

const STALE_AFTER_MS = 30_000;
const HEARTBEAT_MS = 10_000;

class LockRefused extends Schema.TaggedError<LockRefused>()("LockRefused", {
  code: Schema.Unknown,
  cause: Schema.Defect(),
}) {}

const lockErrorCode = (cause: unknown) =>
  Predicate.isObject(cause) && Predicate.hasProperty(cause, "code") ? cause.code : undefined;

interface InstallLock {
  /** Its parent must exist. The lock lives beside the managed folder, so that can be deleted. */
  readonly lockDirectory: string;
  readonly operation: string;
  readonly lostDetail: string;
  readonly unavailableDetail: string;
  readonly busyDetail: string;
  /**
   * `fail` gives up at once, `briefly` waits up to about 15 seconds, and `patiently` waits until
   * the other holder finishes, because its heartbeat shows that it is still working.
   */
  readonly wait: "fail" | "briefly" | "patiently";
  readonly onWaiting?: Effect.Effect<void>;
}

/**
 * Runs `use` while holding a lock that other server processes respect. If the lock is lost, for
 * example because this process stalled past its heartbeat, `use` is interrupted. Call `ensureHeld`
 * directly before a step that must not run twice.
 */
export const withInstallLock = <A, E, R>(
  input: InstallLock,
  use: (ensureHeld: Effect.Effect<void, ProviderInstallationError>) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ProviderInstallationError, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fail = (detail: string, cause?: unknown) =>
        new ProviderInstallationError({
          operation: input.operation,
          detail,
          ...(cause === undefined ? {} : { cause }),
        });
      const lost = yield* Deferred.make<never, ProviderInstallationError>();
      const acquire = Effect.tryPromise({
        try: () =>
          lock(input.lockDirectory, {
            lockfilePath: input.lockDirectory,
            realpath: false,
            stale: STALE_AFTER_MS,
            update: HEARTBEAT_MS,
            onCompromised: (cause) => {
              Deferred.doneUnsafe(lost, Effect.fail(fail(input.lostDetail, cause)));
            },
          }),
        catch: (cause) => new LockRefused({ code: lockErrorCode(cause), cause }),
      }).pipe(
        // Windows briefly denies a folder that another process is deleting.
        Effect.retry({
          while: (error) => error.code === "EPERM" || error.code === "EACCES",
          schedule: Schedule.spaced("100 millis"),
          times: 20,
        }),
      );
      // Each attempt registers its own release, so an interrupted wait can never leak a lock.
      const attempt = Effect.acquireRelease(acquire, (release) =>
        Deferred.isDoneUnsafe(lost)
          ? Effect.void
          : Effect.promise(() => release().catch(() => undefined)),
      );
      const isBusy = (error: LockRefused) => error.code === "ELOCKED";
      yield* attempt.pipe(
        Effect.tapError((error) =>
          isBusy(error) ? (input.onWaiting ?? Effect.void) : Effect.void,
        ),
        Effect.retry({
          while: isBusy,
          schedule: Schedule.spaced(input.wait === "patiently" ? "1 second" : "100 millis"),
          ...(input.wait === "patiently" ? {} : { times: input.wait === "fail" ? 0 : 150 }),
        }),
        Effect.mapError((error) =>
          isBusy(error) ? fail(input.busyDetail) : fail(input.unavailableDetail, error.cause),
        ),
      );
      const ensureHeld = Effect.suspend(() =>
        Deferred.isDoneUnsafe(lost) ? Deferred.await(lost) : Effect.void,
      );
      return yield* Effect.raceFirst(use(ensureHeld), Effect.interruptible(Deferred.await(lost)));
    }),
  );
