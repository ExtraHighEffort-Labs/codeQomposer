// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- a short-lived CLI hands its own stdio, signals and exit code to one child.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import { AGENT_SLICE, agentScopeCommand } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";

import { enterWindowsMemoryJob } from "./windowsJob.ts";

const MiB = 1024 ** 2;
// This process counts toward the Windows cap, and a Node child needs room to start.
const MIN_MEMORY_MIB = 256;
const KILL_GRACE_MS = 5_000;
const COMMAND_TIMEOUT_MS = 5_000;
// Covers the scope's own TimeoutStopSec.
const SCOPE_STOP_TIMEOUT_MS = 15_000;
const CANCELLED_EXIT_CODE = 130;
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export interface HeavyJobInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly memoryMiB: number;
  readonly cpuCount: number;
  readonly signal?: AbortSignal;
}

interface Boundary {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell: boolean;
  /** Ends the whole job; `force` follows when a polite stop outlasted its grace. */
  readonly stop: (child: NodeChildProcess.ChildProcess, force: boolean) => void;
  /** Ends what the command left running once it has exited. */
  readonly finish: (cancelled: boolean) => Promise<void>;
}

const signalExitCode = (signal: NodeJS.Signals) => 128 + (NodeOS.constants.signals[signal] ?? 0);

/** Caps worker counts and Node's heap, keeping any smaller limit the caller already set. */
export function heavyJobEnvironment(
  environment: NodeJS.ProcessEnv,
  limits: { readonly memoryMiB: number; readonly cpuCount: number },
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const env = { ...environment };
  // Windows names ignore case, but a copy of process.env does not.
  const keyOf = (name: string) =>
    (platform === "win32" && Object.keys(env).find((key) => key.toUpperCase() === name)) || name;

  for (const name of ["GOMAXPROCS", "RAYON_NUM_THREADS", "VITEST_MAX_WORKERS"]) {
    const key = keyOf(name);
    const value = env[key]?.trim() ?? "";
    // Vitest also takes a share of the CPUs, such as 50%.
    const percent = name === "VITEST_MAX_WORKERS" ? /^(\d+)%$/.exec(value)?.[1] : undefined;
    const workers =
      percent !== undefined
        ? Math.round((Number(percent) / 100) * NodeOS.availableParallelism())
        : /^\d+$/.test(value)
          ? Number(value)
          : 0;
    // Zero means "choose for me" to Go and Rayon.
    if (workers < 1 || workers > limits.cpuCount) env[key] = String(limits.cpuCount);
  }

  const key = keyOf("NODE_OPTIONS");
  const options = env[key] ?? "";
  const heapMiB = Math.floor(limits.memoryMiB * 0.75);
  const current = Number(
    [...options.matchAll(/--max[-_]old[-_]space[-_]size=(\d+)/g)].at(-1)?.[1] ?? 0,
  );
  // V8 uses the last value, so the caller's other options stay exactly as written.
  if (current < 1 || current > heapMiB) {
    env[key] = `${options} --max-old-space-size=${heapMiB}`.trimStart();
  }
  return env;
}

const run = (command: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv) =>
  NodeChildProcess.spawnSync(command, [...args], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: COMMAND_TIMEOUT_MS,
  });

interface PosixProcess {
  readonly pid: number;
  readonly parent: number;
  /** Tells a process from a later one that reused its pid. */
  readonly started: string;
}

function posixProcesses(platform: NodeJS.Platform): ReadonlyArray<PosixProcess> {
  if (platform !== "linux") {
    const { stdout } = run("ps", ["-A", "-o", "pid=,ppid=,lstart="], process.env);
    return [...(stdout ?? "").matchAll(/^\s*(\d+)\s+(\d+)\s+(.+)$/gm)].map((match) => ({
      pid: Number(match[1]),
      parent: Number(match[2]),
      started: match[3]!.trim(),
    }));
  }
  // Minimal containers have no ps.
  return NodeFS.readdirSync("/proc").flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    try {
      const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
      // Fields after the name: state, ppid, ... and starttime, field 22 of the whole line.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return [{ pid: Number(pid), parent: Number(fields[1]), started: fields[19] ?? "" }];
    } catch {
      return [];
    }
  });
}

/**
 * No memory cap: without cgroups a POSIX host has no limit on a tree's total memory, and
 * `ulimit -v` breaks runtimes that reserve address space. The child stays in this process
 * group, so a terminal's Ctrl+C and a harness's group kill still reach it.
 */
function portableBoundary(
  command: string,
  args: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): Boundary {
  const tree = new Map<number, string>();
  const signalTree = (signal: NodeJS.Signals) => {
    let live: ReadonlyArray<PosixProcess> = [];
    try {
      live = posixProcesses(platform);
    } catch {}
    const held = new Set(
      live.filter(({ pid, started }) => tree.get(pid) === started).map(({ pid }) => pid),
    );
    let size: number;
    do {
      size = held.size;
      for (const { pid, parent, started } of live) {
        if (!held.has(parent) || held.has(pid)) continue;
        held.add(pid);
        tree.set(pid, started);
      }
    } while (held.size > size);
    for (const pid of held) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
  };
  return {
    command,
    args,
    shell: false,
    stop: (child, force) => {
      const signal = force ? "SIGKILL" : "SIGTERM";
      if (!force) {
        try {
          const root = posixProcesses(platform).find(({ pid }) => pid === child.pid);
          if (root !== undefined) tree.set(root.pid, root.started);
        } catch {}
      }
      signalTree(signal);
      if (tree.size === 0) child.kill(signal);
    },
    finish: async (cancelled) => {
      if (cancelled) signalTree("SIGKILL");
    },
  };
}

/** Undefined when this host has no usable systemd user manager. */
function systemdBoundary(
  command: string,
  args: ReadonlyArray<string>,
  memoryMiB: number,
): Boundary | undefined {
  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
  const env = { ...process.env, XDG_RUNTIME_DIR: runtimeDir };
  const unit = `t3code-heavy-${NodeCrypto.randomUUID().slice(0, 8)}.scope`;
  let owner: string | undefined;
  try {
    owner = /\/(t3code-[^/\n]+\.scope)(?:\/|$)/m.exec(
      NodeFS.readFileSync("/proc/self/cgroup", "utf8"),
    )?.[1];
  } catch {}
  const required = [
    "--collect",
    `--property=MemoryMax=${memoryMiB}M`,
    "--property=MemorySwapMax=0",
    "--property=TimeoutStopSec=10s",
  ];
  // Newest first: older systemd rejects the leading ones.
  const optional = [
    "--expand-environment=no",
    "--property=OOMPolicy=stop",
    // Leaving the agent's scope must not let the job outlive the agent.
    ...(owner === undefined ? [] : [`--property=BindsTo=${owner}`]),
  ];
  let options: ReadonlyArray<string> | undefined;
  for (let skipped = 0; skipped <= optional.length && options === undefined; skipped++) {
    const candidate = [...required, ...optional.slice(skipped)];
    const probe = run(
      "systemd-run",
      ["--user", "--scope", "--quiet", `--slice=${AGENT_SLICE}`, ...candidate, "--", "true"],
      env,
    );
    if (probe.error !== undefined) return undefined;
    if (probe.status === 0) options = candidate;
  }
  if (options === undefined) return undefined;
  return {
    // The inner shell finds the command as the caller's shell would, and reports a missing one.
    ...agentScopeCommand({
      command: "/bin/sh",
      args: ["-c", 'exec "$@"', "t3-heavy", command, ...args],
      scope: { systemdRun: "systemd-run", slice: AGENT_SLICE, unit, runtimeDir, options },
    }),
    shell: false,
    stop: (child, force) => {
      // The child is signalled too, because its scope may not be registered yet.
      child.kill(force ? "SIGKILL" : "SIGTERM");
      const verb = force ? ["kill", "--signal=SIGKILL"] : ["stop", "--no-block"];
      run("systemctl", ["--user", ...verb, unit], env);
    },
    finish: () =>
      new Promise((resolve) => {
        NodeChildProcess.execFile(
          "systemctl",
          ["--user", "stop", unit],
          { env, timeout: SCOPE_STOP_TIMEOUT_MS },
          () => resolve(),
        );
      }),
  };
}

function windowsBoundary(
  resolved: { readonly command: string; readonly args: ReadonlyArray<string>; shell: boolean },
  memoryMiB: number,
): Boundary {
  const job = enterWindowsMemoryJob(memoryMiB * MiB);
  return {
    ...resolved,
    stop: () => {
      job.stopOthers();
    },
    finish: async () => {
      // Termination is asynchronous; anything left after this ends when this process exits.
      for (let attempt = 0; attempt < 100 && job.stopOthers() > 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  };
}

/**
 * Runs one command with a cap on its whole process tree's memory and resolves with the code to
 * exit with. Call it ONLY from a short-lived CLI process: on Windows it permanently puts the
 * calling process in the capped job, so the command starts inside it. Rejects, without starting
 * the command, when Windows cannot apply the cap.
 */
export async function runHeavyJob(input: HeavyJobInput): Promise<number> {
  const { command, args, memoryMiB, cpuCount, signal } = input;
  if (!Number.isSafeInteger(memoryMiB) || memoryMiB < MIN_MEMORY_MIB) {
    throw new RangeError(`A heavy job needs a whole number of at least ${MIN_MEMORY_MIB} MiB.`);
  }
  if (!Number.isSafeInteger(cpuCount) || cpuCount < 1) {
    throw new RangeError("A heavy job needs a whole number of at least 1 CPU.");
  }
  const platform = Effect.runSync(HostProcess.Platform);
  const env = heavyJobEnvironment(process.env, { memoryMiB, cpuCount }, platform);
  const resolved = await Effect.runPromise(
    resolveSpawnCommand(command, args, { env, bypassNpmShim: true }),
  );
  if (signal?.aborted) return CANCELLED_EXIT_CODE;

  const boundary =
    platform === "win32"
      ? windowsBoundary(resolved, memoryMiB)
      : ((platform === "linux"
          ? systemdBoundary(resolved.command, resolved.args, memoryMiB)
          : undefined) ?? portableBoundary(resolved.command, resolved.args, platform));

  let cancelledWith: number | undefined;
  let forceTimer: NodeJS.Timeout | undefined;
  let child: NodeChildProcess.ChildProcess | undefined;
  const cancel = (code: number) => {
    if (cancelledWith !== undefined) return;
    cancelledWith = code;
    if (child === undefined) return;
    const running = child;
    boundary.stop(running, false);
    forceTimer = setTimeout(() => boundary.stop(running, true), KILL_GRACE_MS);
  };
  const onAbort = () => cancel(CANCELLED_EXIT_CODE);
  const onSignal = (received: NodeJS.Signals) => cancel(signalExitCode(received));
  signal?.addEventListener("abort", onAbort, { once: true });
  for (const name of FORWARDED_SIGNALS) process.on(name, onSignal);
  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      child = NodeChildProcess.spawn(boundary.command, [...boundary.args], {
        env,
        shell: boundary.shell,
        stdio: "inherit",
        windowsHide: true,
      });
      child.once("error", reject);
      child.once("exit", (code, exitSignal) =>
        resolve(code ?? (exitSignal === null ? 1 : signalExitCode(exitSignal))),
      );
    });
    return cancelledWith ?? exitCode;
  } finally {
    child = undefined;
    clearTimeout(forceTimer);
    await boundary.finish(cancelledWith !== undefined);
    signal?.removeEventListener("abort", onAbort);
    for (const name of FORWARDED_SIGNALS) process.off(name, onSignal);
  }
}
