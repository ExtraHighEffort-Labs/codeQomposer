// oxlint-disable effecttsgo/node-builtin-import -- OS file locks need one synchronous step per attempt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const SQLITE_BUSY = 5;

/** Caps running work across every server of one OS login. The OS frees a dead server's slots. */
export class HostSlots extends Context.Service<
  HostSlots,
  {
    /** Never waits. Undefined means no slot could be taken; the returned release is idempotent. */
    readonly tryAcquire: (
      kind: "agent" | "heavy",
      maximum: number,
    ) => Effect.Effect<Effect.Effect<void> | undefined>;
  }
>()("t3/headroom/HostSlots") {}

// One OS home across app data roots. An isolated test login keeps its locks to itself.
function loginDirectory() {
  return NodePath.join(NodeOS.homedir(), ".cache", "codeqomposer-host-slots");
}

function prepareDirectory(directory: string) {
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const entry = NodeFS.lstatSync(directory);
  const uid = process.getuid?.();
  // Windows reports no owner or mode here; the profile's permissions protect it.
  const foreign = uid !== undefined && (entry.uid !== uid || (entry.mode & 0o077) !== 0);
  if (!entry.isDirectory() || foreign) {
    throw new Error("The host slot directory is not a private directory of this user.");
  }
}

/** Hold an empty file's OS lock, or return undefined if another server has it. */
function tryLock(file: string) {
  // Only lstat: closing a plain descriptor would drop this process's POSIX locks on the file.
  const entry = NodeFS.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error("A host slot is not a regular file.");
  const db = new NodeSqlite.DatabaseSync(file, { timeout: 0 });
  try {
    // No data is written. Avoid a rollback journal for each busy slot on Windows.
    db.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    // node:sqlite reports extended codes whose low byte is the primary code.
    const code = error instanceof Error && "errcode" in error ? Number(error.errcode) : 0;
    if ((code & 0xff) === SQLITE_BUSY) return undefined;
    throw error;
  }
}

const make = Effect.fn("HostSlots.make")(function* (resolveDirectory: () => string) {
  const held = new Map<string, NodeSqlite.DatabaseSync>();
  let closed = false;
  let warned = false;

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      for (const db of held.values()) db.close();
      held.clear();
    }),
  );

  function take(kind: "agent" | "heavy", maximum: number) {
    if (closed) return undefined;
    const directory = resolveDirectory();
    prepareDirectory(directory);
    for (let index = 0; index < maximum; index++) {
      const name = `${kind}-${index}.sqlite`;
      if (held.has(name)) continue;
      const db = tryLock(NodePath.join(directory, name));
      if (!db) continue;
      held.set(name, db);
      return Effect.sync(() => {
        if (held.get(name) !== db) return;
        held.delete(name);
        db.close();
      });
    }
    return undefined;
  }

  return HostSlots.of({
    tryAcquire: Effect.fn("HostSlots.tryAcquire")(function* (kind, maximum) {
      const attempt = yield* Effect.sync(() => {
        try {
          return { release: take(kind, maximum) };
        } catch (cause) {
          return { cause };
        }
      });
      if (!("cause" in attempt)) {
        warned = false;
        return attempt.release;
      }
      // Fail closed: an unusable lock cannot prove there is room. Callers retry, so warn once.
      if (!warned) {
        warned = true;
        yield* Effect.logWarning(
          "Host slots are unavailable, so new work must wait",
          attempt.cause,
        );
      }
      return undefined;
    }),
  });
});

export const layer = Layer.effect(HostSlots, make(loginDirectory));

/** Isolated slots for tests. */
export const layerAt = (directory: string) =>
  Layer.effect(
    HostSlots,
    make(() => directory),
  );
