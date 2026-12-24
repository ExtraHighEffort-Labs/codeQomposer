// oxlint-disable effecttsgo/node-builtin-import -- The dev script test uses real temporary folders.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import { describe, expect, it } from "@effect/vitest";

// Stands in for the server: it stops like the real one and takes orders from stdin.
const SERVER_SOURCE = `
import * as NodeRuntime from ${JSON.stringify(import.meta.resolve("@effect/platform-node/NodeRuntime"))};
import * as Effect from ${JSON.stringify(import.meta.resolve("effect/Effect"))};
import * as Stream from ${JSON.stringify(import.meta.resolve("effect/Stream"))};
import * as NodeReadline from "node:readline";
import { awaitStop, reportBusy } from ${JSON.stringify(new URL("../src/devLauncher.ts", import.meta.url).href)};

const orders = Stream.fromAsyncIterable(
  NodeReadline.createInterface({ input: process.stdin }),
  (cause) => cause,
).pipe(
  Stream.tap((order) => Effect.sync(() => {
    if (order === "exit") process.exit(3);
  })),
  Stream.map((order) => order === "busy"),
);
const server = Effect.sync(() => console.log("started")).pipe(
  Effect.andThen(reportBusy(orders.pipe(Stream.tap((busy) => Effect.sync(() => console.log(busy ? "busy" : "idle")))))),
  Effect.andThen(Effect.sync(() => process.exit(0))),
  Effect.ensuring(Effect.sync(() => console.log("shut down cleanly"))),
);
NodeRuntime.runMain(
  Effect.raceFirst(awaitStop().pipe(Effect.andThen(Effect.interrupt)), server),
  { disableErrorReporting: true },
);
`;

async function launch(env: NodeJS.ProcessEnv = {}) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-dev-launcher-"));
  const serverDir = NodePath.join(root, "apps/server");
  await NodeFSP.mkdir(NodePath.join(serverDir, "scripts"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(serverDir, "src"));
  await NodeFSP.writeFile(NodePath.join(serverDir, "package.json"), '{"type":"module"}');
  await NodeFSP.writeFile(NodePath.join(serverDir, "src/bin.ts"), SERVER_SOURCE);
  await NodeFSP.copyFile(
    NodePath.join(import.meta.dirname, "dev.ts"),
    NodePath.join(serverDir, "scripts/dev.ts"),
  );
  const launcher = NodeChildProcess.spawn(process.execPath, ["scripts/dev.ts"], {
    cwd: serverDir,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = new Promise<number | null>((resolve) => launcher.once("close", resolve));
  const lines = NodeReadline.createInterface({ input: launcher.stdout })[Symbol.asyncIterator]();
  return {
    closed,
    order: (order: "busy" | "idle" | "exit") => launcher.stdin.write(`${order}\n`),
    editSource: () => NodeFSP.writeFile(NodePath.join(serverDir, "src/edited.ts"), "export {};"),
    /** Output up to and including the first line that contains `text`. */
    readUntil: async (text: string) => {
      const read: Array<string> = [];
      for (;;) {
        const line = await lines.next();
        if (line.done) return read;
        read.push(line.value);
        if (line.value.includes(text)) return read;
      }
    },
    async [Symbol.asyncDispose]() {
      // The stand-in server exits when its input ends, even once the launcher is gone.
      launcher.stdin.end();
      launcher.kill();
      await closed;
      await NodeFSP.rm(root, { recursive: true });
    },
  };
}

describe("dev server launcher", () => {
  it("lets the server shut down before restarting it for a source edit", async () => {
    await using dev = await launch();
    await dev.readUntil("started");
    await dev.editSource();
    const restart = await dev.readUntil("started");
    expect(restart).toEqual([
      expect.stringContaining("edited.ts changed"),
      "shut down cleanly",
      "started",
    ]);
  });

  it("holds a restart until running agents finish", async () => {
    await using dev = await launch();
    await dev.readUntil("started");
    dev.order("busy");
    await dev.readUntil("busy");
    await dev.editSource();
    expect(await dev.readUntil("changed")).toEqual([
      expect.stringContaining("when running agents finish"),
    ]);
    dev.order("idle");
    expect(await dev.readUntil("started")).toEqual(["idle", "shut down cleanly", "started"]);
  });

  it("ignores source edits with watching off", async () => {
    await using dev = await launch({ T3CODE_DEV_WATCH: "0" });
    await dev.readUntil("started");
    await dev.editSource();
    dev.order("exit");
    // Watching keeps the launcher alive after its server exits.
    expect(await dev.closed).toBe(3);
    expect(await dev.readUntil("started")).toEqual([expect.stringContaining("exited (3)")]);
  });
});
