// oxlint-disable effecttsgo/node-builtin-import -- hashes the home's path once to name its files, and names a sign-out.
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as NodeCrypto from "node:crypto";

import { harnessHomeKey } from "./environment.ts";

export type BilledRoute = "account" | "apiKey";

export interface HarnessBilling {
  /** The account once it was in use in this Harness home, until a message goes to a key. */
  readonly lastRoute: Effect.Effect<BilledRoute | undefined>;
  /** Records the account and ends every agreement to use a key while it was signed out. */
  readonly useAccount: Effect.Effect<void, PlatformError.PlatformError>;
  readonly useKey: Effect.Effect<void, PlatformError.PlatformError>;
  /** Names the current sign-out, so that agreeing to a key counts for this one only. */
  readonly signOutId: Effect.Effect<string, PlatformError.PlatformError>;
  /** Harness itself refuses API keys in this home, which is what an ACP v1 adapter relies on. */
  readonly isAccountOnly: Effect.Effect<boolean>;
  /** Makes Harness refuse API keys, so a sign-out in the last moment cannot move a message to one. */
  readonly requireAccount: Effect.Effect<void, PlatformError.PlatformError>;
}

/** Kept on disk and per home, because conversations and servers end while the credentials stay. */
export const makeHarnessBilling = Effect.fn("DeepSeekHarness.makeBilling")(function* (
  home: string,
): Effect.fn.Return<
  HarnessBilling,
  never,
  FileSystem.FileSystem | Path.Path | ProviderHost.ProviderHost
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { paths } = yield* ProviderHost.ProviderHost;
  const homeId = NodeCrypto.createHash("sha256")
    .update(yield* harnessHomeKey(home))
    .digest("hex")
    .slice(0, 16);
  const stateFile = (name: string) =>
    path.join(paths.stateDir, "deepseek-harness", `${name}-${homeId}`);
  const routeFile = stateFile("billed");
  const signOutFile = stateFile("sign-out");
  const write = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  // The adapter's own marker. Only its existence counts.
  const accountOnly = path.join(home, "deepseek-harness-acp", "account-only");
  const lastRoute: HarnessBilling["lastRoute"] = fs.readFileString(routeFile).pipe(
    Effect.map((route): BilledRoute => (route.trim() === "apiKey" ? "apiKey" : "account")),
    // A record that cannot be read counts as the account, so a key still has to be confirmed.
    Effect.catch((error) =>
      Effect.succeed(error.reason._tag === "NotFound" ? undefined : ("account" as const)),
    ),
  );
  const saveRoute = (route: BilledRoute) =>
    lastRoute.pipe(
      Effect.flatMap((last) => (last === route ? Effect.void : write(routeFile, route))),
    );
  return {
    lastRoute,
    useAccount: fs.remove(signOutFile, { force: true }).pipe(Effect.andThen(saveRoute("account"))),
    useKey: saveRoute("apiKey"),
    signOutId: fs.readFileString(signOutFile).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          Effect.sync(() => NodeCrypto.randomUUID()).pipe(
            Effect.tap((id) => write(signOutFile, id)),
          ),
      ),
    ),
    isAccountOnly: fs.exists(accountOnly).pipe(Effect.orElseSucceed(() => false)),
    requireAccount: fs
      .makeDirectory(path.dirname(accountOnly), { recursive: true, mode: 0o700 })
      .pipe(
        Effect.andThen(
          fs.writeFileString(
            accountOnly,
            "codeQomposer used a DeepSeek account here. An API key saved in Harness is billed only if\nDSH_ACP_ALLOW_API_KEY=1 is set or this file is deleted.\n",
            { flag: "wx", mode: 0o600 },
          ),
        ),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      ),
  };
});
