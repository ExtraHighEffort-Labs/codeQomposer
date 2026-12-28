// oxlint-disable effecttsgo/node-builtin-import -- the job must own a separate process, never this test worker.
import * as NodeChildProcess from "node:child_process";
import * as NodeStreamConsumers from "node:stream/consumers";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { heavyJobEnvironment, type HeavyJobInput } from "./heavyJob.ts";

const WRAPPER = `
import { runHeavyJob } from ${JSON.stringify(new URL("./heavyJob.ts", import.meta.url).href)};
const controller = new AbortController();
process.once("message", () => controller.abort());
process.exitCode = await runHeavyJob({
  ...JSON.parse(process.env.HEAVY_JOB_INPUT),
  signal: controller.signal,
});
process.disconnect();
`;

/** Runs `script` in Node through a separate wrapper process, as the CLI would. */
function startJob(script: string, input: Partial<HeavyJobInput> = {}) {
  const wrapper = NodeChildProcess.spawn(process.execPath, ["--input-type=module", "-e", WRAPPER], {
    env: {
      ...process.env,
      HEAVY_JOB_INPUT: JSON.stringify({
        command: process.execPath,
        memoryMiB: 512,
        cpuCount: 1,
        ...input,
        args: ["-e", script, ...(input.args ?? [])],
      }),
    },
    stdio: ["pipe", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    wrapper.once("error", reject);
    wrapper.once("exit", resolve);
  });
  return { wrapper, exit };
}

async function runJob(script: string, input?: Partial<HeavyJobInput>, stdin = "") {
  const { wrapper, exit } = startJob(script, input);
  wrapper.stdin!.end(stdin);
  const [code, stdout, stderr] = await Promise.all([
    exit,
    NodeStreamConsumers.text(wrapper.stdout!),
    NodeStreamConsumers.text(wrapper.stderr!),
  ]);
  return { code, stdout, stderr };
}

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Commits at most 640 MiB without touching the pages, so even an uncapped run stays cheap.
const ALLOCATE = `
const held = [];
try {
  for (let i = 0; i < 40; i++) held.push(Buffer.alloc(16 * 1024 * 1024));
} catch {
  process.exit(7);
}
process.stdout.write("allocated " + held.length);
`;

describe("heavyJobEnvironment", () => {
  it("bounds workers and heap without raising a smaller caller limit", () => {
    const limits = { memoryMiB: 4096, cpuCount: 2 };
    assert.deepStrictEqual(heavyJobEnvironment({}, limits, "linux"), {
      GOMAXPROCS: "2",
      RAYON_NUM_THREADS: "2",
      VITEST_MAX_WORKERS: "2",
      NODE_OPTIONS: "--max-old-space-size=3072",
    });
    const smaller = {
      GOMAXPROCS: "1",
      RAYON_NUM_THREADS: "1",
      VITEST_MAX_WORKERS: "1",
      NODE_OPTIONS: '--require "./a b.js" --max_old_space_size=1024',
    };
    assert.deepStrictEqual(heavyJobEnvironment(smaller, limits, "linux"), smaller);
    assert.deepStrictEqual(
      heavyJobEnvironment(
        {
          Gomaxprocs: "16",
          RAYON_NUM_THREADS: "0",
          VITEST_MAX_WORKERS: "100000%",
          NODE_OPTIONS: "--trace-warnings --max-old-space-size=8192",
        },
        limits,
        "win32",
      ),
      {
        Gomaxprocs: "2",
        RAYON_NUM_THREADS: "2",
        VITEST_MAX_WORKERS: "2",
        NODE_OPTIONS: "--trace-warnings --max-old-space-size=8192 --max-old-space-size=3072",
      },
    );
  });
});

describe.runIf(HostProcess.Platform.defaultValue() === "win32")("runHeavyJob on Windows", () => {
  it("fails allocations past the job's memory cap", async () => {
    const roomy = await runJob(ALLOCATE, { memoryMiB: 2048 });
    assert.deepStrictEqual([roomy.code, roomy.stdout], [0, "allocated 40"], roomy.stderr);
    const capped = await runJob(ALLOCATE, { memoryMiB: 384 });
    assert.notStrictEqual(capped.code, 0);
    assert.strictEqual(capped.stdout, "");
  });

  it("counts a grandchild's memory toward the same cap", async () => {
    const nested = `
      const { status } = require("node:child_process").spawnSync(
        process.execPath, ["-e", ${JSON.stringify(ALLOCATE)}], { stdio: "inherit" });
      process.stdout.write("grandchild " + (status === 0 ? "uncapped" : "capped"));
    `;
    const result = await runJob(nested, { memoryMiB: 448 });
    assert.strictEqual(result.stdout, "grandchild capped", result.stderr);
  });

  it("passes argv, stdio and the exit code through, then ends detached leftovers", async () => {
    const script = `
      const child = require("node:child_process").spawn(
        process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      child.unref();
      const input = require("node:fs").readFileSync(0, "utf8");
      process.stderr.write("warned");
      process.stdout.write(JSON.stringify({ pid: child.pid, input, args: process.argv.slice(1) }));
      process.exitCode = 5;
    `;
    const args = ["two words", 'a "quote"', "", "100%", "back\\slash\\"];
    const result = await runJob(script, { args }, "typed");
    assert.strictEqual(result.code, 5, result.stderr);
    assert.strictEqual(result.stderr, "warned");
    const { pid, ...rest } = JSON.parse(result.stdout);
    assert.deepStrictEqual(rest, { input: "typed", args });
    assert.isFalse(isRunning(pid));
  });

  it("ends the whole tree when cancelled or when the wrapper is killed", async () => {
    const script = `
      const child = require("node:child_process").spawn(
        process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      process.stdout.write(process.pid + " " + child.pid);
      setInterval(() => {}, 1000);
    `;
    const start = async () => {
      const { wrapper, exit } = startJob(script);
      const pids = await new Promise<ReadonlyArray<number>>((resolve, reject) => {
        wrapper.stdout!.once("data", (chunk) => resolve(String(chunk).split(" ").map(Number)));
        void exit.then((code) => reject(new Error(`The job exited early with ${code}.`)), reject);
      });
      // Both processes hold the pipe or the job, so its end means the tree is gone.
      const closed = new Promise((resolve) => wrapper.once("close", resolve));
      return { wrapper, exit, pids, closed };
    };
    const cancelled = await start();
    cancelled.wrapper.send("cancel");
    assert.strictEqual(await cancelled.exit, 130);
    await cancelled.closed;
    assert.deepStrictEqual(cancelled.pids.map(isRunning), [false, false]);

    const killed = await start();
    killed.wrapper.kill();
    await killed.closed;
    assert.isFalse(isRunning(killed.pids[0]!));
  });
});
