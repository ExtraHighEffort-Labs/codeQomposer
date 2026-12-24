// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- Standalone Node watch launcher.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const serverDir = NodePath.resolve(import.meta.dirname, "..");
const entry = "src/bin.ts";
const watching = process.env.T3CODE_DEV_WATCH !== "0";
const STOP_GRACE_MS = 5_000;
const packageDirs = [
  serverDir,
  ...NodeFS.globSync("../../packages/*/package.json", { cwd: serverDir }).map((file) =>
    NodePath.resolve(serverDir, NodePath.dirname(file)),
  ),
];

let child: NodeChildProcess.ChildProcess | undefined;
let startedAt = 0;
let restartPending = false;
let stopping = false;
// Whether agents are running, or undefined until the server listens for a stop message.
let busy: boolean | undefined;
let debounce: NodeJS.Timeout | undefined;
const changedPaths = new Map<string, NodeFS.WatchEventType>();

// `node --watch` cannot be used: on Windows, libuv reports NTFS last-access updates as changes,
// so merely reading a source file (or an installed dependency directory) restarted the server.
// A path counts as changed only when it is gone or written since the running server started.
// A moved-in directory counts via its rename: its files may report nothing or keep older timestamps.
const isWrittenSinceStart = ([path, event]: [string, NodeFS.WatchEventType]) => {
  try {
    const stats = NodeFS.statSync(path);
    if (stats.isDirectory()) return event === "rename" && NodeFS.lstatSync(path).isDirectory();
    return Math.max(stats.mtimeMs, stats.ctimeMs) >= startedAt;
  } catch {
    return true;
  }
};

// Signals end a Windows process before it can close its sessions, so ask over IPC first.
const stopChild = (signal: NodeJS.Signals) => {
  if (!child) return;
  if (busy === undefined || !child.connected) {
    child.kill(signal);
    return;
  }
  const stopped = child;
  stopped.send({ type: "stop" });
  const kill = setTimeout(() => stopped.kill("SIGKILL"), STOP_GRACE_MS);
  stopped.once("exit", () => clearTimeout(kill));
};

const start = () => {
  startedAt = Date.now();
  restartPending = false;
  busy = undefined;
  child = NodeChildProcess.spawn(process.execPath, [entry, ...process.argv.slice(2)], {
    cwd: serverDir,
    env: { ...process.env, T3CODE_DEV_LAUNCHER_PID: String(process.pid) },
    stdio: ["inherit", "inherit", "inherit", "ipc"],
  });
  child.on("error", (error) => console.error(error));
  child.on("message", (message: { readonly type?: unknown; readonly busy?: unknown }) => {
    if (message.type !== "busy") return;
    const finished = busy === true && message.busy === false;
    busy = message.busy === true;
    if (finished && restartPending && !stopping) stopChild("SIGTERM");
  });
  child.on("exit", (code, signal) => {
    child = undefined;
    if (!stopping && restartPending) return start();
    if (stopping || !watching) {
      process.exitCode = code ?? (signal === null ? 1 : 128 + NodeOS.constants.signals[signal]);
    }
    if (stopping) return;
    console.log(
      `[dev] '${entry}' exited (${signal ?? code}).${watching ? " Waiting for file changes before restarting..." : ""}`,
    );
  });
};

const flush = () => {
  debounce = undefined;
  const [changed] = [...changedPaths].find(isWrittenSinceStart) ?? [];
  changedPaths.clear();
  if (changed === undefined || stopping || restartPending) return;
  const file = NodePath.relative(serverDir, changed);
  restartPending = true;
  if (busy) {
    console.log(`[dev] ${file} changed. '${entry}' restarts when running agents finish.`);
    return;
  }
  console.log(`[dev] Restarting '${entry}': ${file} changed`);
  if (child) stopChild("SIGTERM");
  else start();
};

const onChange = (path: string, event: NodeFS.WatchEventType) => {
  if (changedPaths.get(path) !== "rename") changedPaths.set(path, event);
  debounce ??= setTimeout(flush, 200);
};

// oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone launcher has no Effect runtime.
const linux = NodeOS.platform() === "linux";
// Linux recursive watches stay on a replaced directory's old inode, so watch each directory
// itself and reattach a child whenever its name is renamed.
const watchSrc = (src: string, nested = false): { close(): void } | undefined => {
  const children = new Map<string, { close(): void }>();
  let watcher: NodeFS.FSWatcher | undefined;
  const close = () => [watcher, ...children.values()].forEach((handle) => handle?.close());
  const attach = (name: string) => {
    children.get(name)?.close();
    children.delete(name);
    const child = watchSrc(NodePath.join(src, name), true);
    if (child) children.set(name, child);
  };
  try {
    if (nested && !NodeFS.lstatSync(src, { throwIfNoEntry: false })?.isDirectory()) return;
    watcher = NodeFS.watch(src, { recursive: !linux }, (event, name) => {
      if (linux && name && event === "rename") attach(name);
      onChange(name ? NodePath.join(src, name) : src, event);
    });
    for (const name of linux ? NodeFS.readdirSync(src) : []) attach(name);
    return { close };
  } catch (error) {
    close();
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    if (linux && error instanceof Error && "code" in error && error.code === "ENOTDIR") return;
    throw error;
  }
};

// Watch only each workspace package's src and package.json, never its node_modules.
// A renamed src root keeps its watch on the old tree: reattach, or wait for the next rename if gone.
const watchers = (watching ? packageDirs : []).flatMap((dir) => {
  const src = NodePath.join(dir, "src");
  let srcWatcher = watchSrc(src);
  return [
    NodeFS.watch(dir, (event, name) => {
      if (name === "package.json") onChange(NodePath.join(dir, name), event);
      if (name !== "src" || event !== "rename") return;
      srcWatcher?.close();
      srcWatcher = watchSrc(src);
      onChange(src, event);
    }),
    { close: () => srcWatcher?.close() },
  ];
});

const stop = (signal: NodeJS.Signals) => {
  stopping = true;
  clearTimeout(debounce);
  for (const watcher of watchers) watcher.close();
  stopChild(signal);
};
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGHUP", () => stop("SIGTERM"));

start();
