// oxlint-disable effecttsgo/global-timers -- CLI fast path on a raw local socket, before the Effect CLI runtime loads.
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { runHeavyJob } from "../process/heavyJob.ts";
import * as Protocol from "./HeavyLeaseProtocol.ts";

// An idle queue grants at once; only a real wait is worth a message.
const WAITING_NOTICE_MS = 500;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const USAGE = "Usage: t3 heavy -- <command> [args...]\n";

type Limits = typeof Protocol.Limits.Type;

const encodeRequest = Schema.encodeSync(Protocol.Request);
const decodeReply = Schema.decodeUnknownOption(Protocol.Reply);
const decodeLimits = Schema.decodeUnknownOption(Schema.fromJsonString(Protocol.Limits));

interface HeavyLease {
  readonly limits: Limits;
  /** Aborts when the server ends the lease, or after `release`. */
  readonly lost: AbortSignal;
  readonly release: () => void;
}

/** Holds a lease for as long as its connection stays open. Aborting `signal` leaves the queue. */
export function acquireHeavyLease(input: {
  readonly address: string;
  readonly capability: string;
  readonly signal: AbortSignal;
  readonly onWaiting: () => void;
}): Promise<HeavyLease> {
  return new Promise((resolve, reject) => {
    const lost = new AbortController();
    const socket = NodeNet.createConnection(input.address);
    socket.setEncoding("utf8");
    let buffer = "";
    let settled = false;
    let notice: ReturnType<typeof setTimeout> | undefined;

    const settle = () => {
      settled = true;
      clearTimeout(notice);
      input.signal.removeEventListener("abort", onAbort);
    };
    const fail = (message: string) => {
      if (settled) return;
      settle();
      socket.destroy();
      reject(new Error(message));
    };
    const onAbort = () => fail("The heavy command was cancelled.");

    socket.on("error", () => fail("codeQomposer's heavy command queue is not reachable."));
    socket.once("close", () => {
      if (settled) lost.abort();
      else fail("codeQomposer closed the heavy command queue.");
    });
    socket.once("connect", () =>
      socket.write(`${encodeRequest({ version: 1, capability: input.capability })}\n`),
    );
    socket.on("data", (chunk: string) => {
      if (settled) return;
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      if (buffer.length > Protocol.FRAME_BYTES) return fail("Unexpected heavy queue reply.");
      for (const line of lines) {
        const reply = decodeReply(line);
        if (Option.isNone(reply)) return fail("Unexpected heavy queue reply.");
        if (reply.value.type === "denied") {
          return fail("This session's heavy command access has ended.");
        }
        if (reply.value.type === "queued") {
          notice ??= setTimeout(input.onWaiting, WAITING_NOTICE_MS);
          continue;
        }
        settle();
        resolve({
          limits: reply.value.limits,
          lost: lost.signal,
          release: () => socket.destroy(),
        });
        return;
      }
    });
    input.signal.addEventListener("abort", onAbort);
    if (input.signal.aborted) onAbort();
  });
}

const loadHeavyJob: typeof runHeavyJob = async (input) =>
  (await import("../process/heavyJob.ts")).runHeavyJob(input);

/** Returns the exit code: the command's own, 128 plus the signal that stopped it, or 1. */
export async function runHeavyCommand(
  argv: ReadonlyArray<string>,
  overrides?: {
    readonly env?: NodeJS.ProcessEnv;
    readonly runJob?: typeof runHeavyJob;
    readonly writeError?: (text: string) => void;
  },
): Promise<number> {
  const env = overrides?.env ?? process.env;
  const runJob = overrides?.runJob ?? loadHeavyJob;
  const writeError = overrides?.writeError ?? ((text: string) => void process.stderr.write(text));
  const [command, ...args] = argv[0] === "--" ? argv.slice(1) : argv;
  if (command === undefined) {
    writeError(USAGE);
    return 2;
  }

  const address = env[Protocol.ADDRESS_ENV];
  const capability = env[Protocol.CAPABILITY_ENV];
  const outer = decodeLimits(env[Protocol.LEASE_ENV]);
  // The command inherits this environment: withhold the lease access, and undo what the CLI's
  // launchers set for themselves.
  delete env[Protocol.ADDRESS_ENV];
  delete env[Protocol.CAPABILITY_ENV];
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.T3CODE_DESKTOP_CLI_LAUNCHER;

  const stop = new AbortController();
  let stoppedBy: (typeof STOP_SIGNALS)[number] | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    stoppedBy ??= STOP_SIGNALS.find((name) => name === signal);
    stop.abort();
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);

  let lease: HeavyLease | undefined;
  try {
    if (Option.isNone(outer)) {
      if (!address || !capability) {
        writeError("t3 heavy: run this from an agent session in codeQomposer.\n");
        return 1;
      }
      lease = await acquireHeavyLease({
        address,
        capability,
        signal: stop.signal,
        onWaiting: () => writeError("t3 heavy: waiting for other heavy commands to finish...\n"),
      });
    }
    const limits = lease?.limits ?? Option.getOrThrow(outer);
    env[Protocol.LEASE_ENV] = JSON.stringify(limits);
    const signal = lease === undefined ? stop.signal : AbortSignal.any([stop.signal, lease.lost]);
    if (!signal.aborted) {
      const code = await runJob({ command, args, ...limits, signal });
      if (!signal.aborted) return code;
    }
    if (stoppedBy === undefined) {
      writeError("t3 heavy: codeQomposer ended the lease, so the command was stopped.\n");
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      writeError(`t3 heavy: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  } finally {
    lease?.release();
    for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
  }
  return stoppedBy === undefined ? 1 : 128 + NodeOS.constants.signals[stoppedBy];
}
