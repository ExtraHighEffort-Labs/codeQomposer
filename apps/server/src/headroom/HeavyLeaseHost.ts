// oxlint-disable effecttsgo/node-builtin-import -- Server-owned private pipe/Unix socket, never a public listener.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";

import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as HeadroomService from "./HeadroomService.ts";
import * as Protocol from "./HeavyLeaseProtocol.ts";

// Each queued command holds one connection, so this also bounds the queue.
const MAX_CONNECTIONS = 256;
const HANDSHAKE_MS = 5_000;
// Stay below macOS's 104-byte and Linux's 108-byte sockaddr_un limits, including NUL.
const UNIX_SOCKET_PATH_BYTES = 100;

const decodeRequest = Schema.decodeUnknownOption(Protocol.Request);
const encodeReply = Schema.encodeSync(Protocol.Reply);

class HeavyLeaseListenError extends Schema.TaggedError<HeavyLeaseListenError>()(
  "HeavyLeaseListenError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not start the heavy command listener.";
  }
}

class HeavyLeaseSocketPathError extends Schema.TaggedError<HeavyLeaseSocketPathError>()(
  "HeavyLeaseSocketPathError",
  { length: Schema.Int },
) {
  override get message() {
    return `The heavy command socket path is too long (${this.length} bytes).`;
  }
}

interface HeavyLeaseOwner {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly parentThreadId?: ThreadId;
  readonly taskId?: string;
  readonly ticketId?: string;
}

export class HeavyLeaseHost extends Context.Service<
  HeavyLeaseHost,
  {
    /**
     * Environment for one provider process. Closing the scope revokes it and ends that provider's
     * waits and leases. Empty when the listener could not start.
     */
    readonly environment: (
      input: HeavyLeaseOwner,
    ) => Effect.Effect<Readonly<Record<string, string>>, never, Scope.Scope>;
  }
>()("t3/headroom/HeavyLeaseHost") {}

interface Grant {
  readonly sockets: Set<NodeNet.Socket>;
  readonly serve: (socket: NodeNet.Socket) => void;
}

// cmd.exe decodes batch files with the console code page, so paths come from the environment.
const WINDOWS_LAUNCHER = [
  "@echo off",
  "setlocal EnableExtensions DisableDelayedExpansion",
  'set "ELECTRON_RUN_AS_NODE=1"',
  `if not defined ${Protocol.ENTRYPOINT_ENV} goto packaged`,
  `"%${Protocol.NODE_ENV}%" "%${Protocol.ENTRYPOINT_ENV}%" heavy %*`,
  "exit /b %errorlevel%",
  ":packaged",
  `"%${Protocol.NODE_ENV}%" heavy %*`,
  "exit /b %errorlevel%",
  "",
].join("\r\n");

const POSIX_LAUNCHER = `#!/bin/sh
ELECTRON_RUN_AS_NODE=1 exec "$${Protocol.NODE_ENV}" \${${Protocol.ENTRYPOINT_ENV}:+"$${Protocol.ENTRYPOINT_ENV}"} heavy "$@"
`;

const closed = (socket: NodeNet.Socket) =>
  Effect.callback<void>((resume) => {
    if (socket.destroyed) return resume(Effect.void);
    const onClose = () => resume(Effect.void);
    socket.once("close", onClose);
    return Effect.sync(() => socket.off("close", onClose));
  });

/** One newline-terminated frame; undefined for a closed, oversized or over-long request. */
const readRequest = (socket: NodeNet.Socket) =>
  Effect.callback<string | undefined>((resume) => {
    let bytes = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      const end = bytes.indexOf(10);
      if (end < 0 && bytes.length < Protocol.FRAME_BYTES) return;
      resume(
        Effect.succeed(
          end === bytes.length - 1 && end < Protocol.FRAME_BYTES
            ? bytes.toString("utf8", 0, end)
            : undefined,
        ),
      );
    };
    const onClose = () => resume(Effect.undefined);
    socket.on("data", onData);
    socket.once("close", onClose);
    return Effect.sync(() => {
      socket.off("data", onData);
      socket.off("close", onClose);
    });
  });

const listen = (server: NodeNet.Server, address: string) =>
  Effect.callback<void, HeavyLeaseListenError>((resume) => {
    const onError = (cause: Error) => resume(Effect.fail(new HeavyLeaseListenError({ cause })));
    server.once("error", onError);
    server.listen(address, () => resume(Effect.void));
    return Effect.sync(() => server.off("error", onError));
  });

const openHost = Effect.fn("HeavyLeaseHost.open")(function* (
  headroom: Pick<HeadroomService.HeadroomService["Service"], "acquire">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = yield* HostProcess.isWindows;
  const self = yield* resolveSelfInvocation();

  const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "t3-heavy-" });
  const directory =
    windows || Buffer.byteLength(path.join(temporary, "s")) <= UNIX_SOCKET_PATH_BYTES
      ? temporary
      : yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "t3-heavy-" });
  const address = windows
    ? `\\\\.\\pipe\\t3-heavy-${NodeCrypto.randomUUID()}`
    : path.join(directory, "s");
  if (!windows && Buffer.byteLength(address) > UNIX_SOCKET_PATH_BYTES) {
    return yield* new HeavyLeaseSocketPathError({ length: Buffer.byteLength(address) });
  }
  const launcher = path.join(directory, windows ? "t3-heavy.cmd" : "t3-heavy");
  yield* fs.writeFileString(launcher, windows ? WINDOWS_LAUNCHER : POSIX_LAUNCHER);
  if (!windows) yield* fs.chmod(launcher, 0o700);

  const grants = new Map<string, Grant>();
  const sockets = new Set<NodeNet.Socket>();
  const handshakes = yield* FiberSet.make<void>();
  const runHandshake = yield* FiberSet.runtime(handshakes)();
  let closing = false;

  const server = NodeNet.createServer((socket) => {
    socket.on("error", () => {});
    if (closing || sockets.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    let handedOff = false;
    runHandshake(
      readRequest(socket).pipe(
        Effect.timeoutOption(HANDSHAKE_MS),
        Effect.flatMap((frame) =>
          Effect.sync(() => {
            const request = decodeRequest(Option.getOrUndefined(frame));
            if (Option.isNone(request) || socket.destroyed) return;
            const grant = grants.get(request.value.capability);
            handedOff = true;
            // Without a reader Node never reports the peer closing.
            socket.resume();
            if (grant === undefined) {
              socket.end(`${encodeReply({ type: "denied" })}\n`);
              return;
            }
            grant.sockets.add(socket);
            socket.once("close", () => grant.sockets.delete(socket));
            grant.serve(socket);
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (!handedOff) socket.destroy();
          }),
        ),
      ),
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      closing = true;
      grants.clear();
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      return stopped;
    }),
  );
  yield* listen(server, address);
  // A failed accept, such as EMFILE, lands here and leaves the listener working.
  server.on("error", () => {});
  if (!windows) yield* fs.chmod(address, 0o600);

  // Follows one provider process, so its span would outlive the operation it describes.
  const serveLease = Effect.fnUntraced(function* (owner: HeavyLeaseOwner, socket: NodeNet.Socket) {
    socket.write(`${encodeReply({ type: "queued" })}\n`);
    const lease = yield* Effect.acquireRelease(
      headroom.acquire({ ...owner, id: NodeCrypto.randomUUID(), kind: "heavy" }),
      (acquired) => acquired.release,
      { interruptible: true },
    );
    const { memoryMiB, cpuCount } = lease.limits;
    socket.write(`${encodeReply({ type: "granted", limits: { memoryMiB, cpuCount } })}\n`);
    return yield* Effect.never;
  });

  const environment = Effect.fn("HeavyLeaseHost.environment")(function* (owner: HeavyLeaseOwner) {
    const capability = NodeCrypto.randomBytes(32).toString("hex");
    const leases = yield* FiberSet.make<void>();
    const runLease = yield* FiberSet.runtime(leases)();
    const grant: Grant = {
      sockets: new Set(),
      serve: (socket) =>
        void runLease(
          serveLease(owner, socket).pipe(
            Effect.scoped,
            Effect.raceFirst(closed(socket)),
            Effect.ignoreCause,
            Effect.ensuring(Effect.sync(() => socket.destroy())),
          ),
        ),
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (!closing) grants.set(capability, grant);
      }),
      () =>
        Effect.sync(() => {
          grants.delete(capability);
          for (const socket of grant.sockets) socket.destroy();
        }).pipe(Effect.andThen(FiberSet.awaitEmpty(leases))),
    );
    return {
      [Protocol.ADDRESS_ENV]: address,
      [Protocol.CAPABILITY_ENV]: capability,
      [Protocol.RUN_ENV]: launcher,
      [Protocol.NODE_ENV]: self.command,
      ...(self.entrypoint === undefined ? {} : { [Protocol.ENTRYPOINT_ENV]: self.entrypoint }),
      // A server started inside a leased command must not pass that lease on to its providers.
      [Protocol.LEASE_ENV]: "",
    };
  });

  return HeavyLeaseHost.of({ environment });
});

/** @public */
export const makeHeavyLeaseHost = Effect.fn("HeavyLeaseHost.make")(function* (
  headroom: Pick<HeadroomService.HeadroomService["Service"], "acquire">,
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const opened = yield* openHost(headroom).pipe(Scope.provide(scope), Effect.result);
  if (opened._tag === "Success") return opened.success;
  yield* Scope.close(scope, Exit.fail(opened.failure));
  yield* Effect.logWarning("Heavy commands are unavailable to agents.", { cause: opened.failure });
  return HeavyLeaseHost.of({
    environment: Effect.fn("HeavyLeaseHost.unavailable")(() => Effect.succeed({})),
  });
});

export const layer = Layer.effect(
  HeavyLeaseHost,
  Effect.flatMap(HeadroomService.HeadroomService, makeHeavyLeaseHost),
);
