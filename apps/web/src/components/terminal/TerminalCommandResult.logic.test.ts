import {
  normalizeTerminalOutput,
  TERMINAL_PALETTES,
  terminalOutputSpans,
} from "@t3tools/shared/terminalOutput";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  CHAT_OUTPUT_MAX_CHARS,
  busyPort,
  commandChatText,
  commandElapsedMs,
  commandResultState,
  dismissCommandCard,
  failedTestCount,
  fixCommandPrompt,
  linkedSegments,
  outputExcerpt,
  outputLines,
  outputLineTone,
  outputLinks,
  restoreCommandCard,
  shownTestSummary,
  testRunSummary,
} from "./TerminalCommandResult.logic";

it("offers a new port only for an explicit address conflict with a valid port", () => {
  expect(busyPort("Error: Port 5173 is already in use\n    at startServer")).toBe(5173);
  expect(busyPort("Error: listen EADDRINUSE: address already in use :::3000")).toBe(3000);
  expect(busyPort("listen EADDRINUSE: address already in use 127.0.0.1:8000")).toBe(8000);
  expect(busyPort("port 5173 is in use, trying another one...")).toBeNull();
  expect(busyPort("Test failed at localhost:3000\nPort 0 is already in use")).toBeNull();
  expect(busyPort("Error: Port 65536 is already in use")).toBeNull();
  expect(busyPort("listen EADDRINUSE: address already in use /tmp/server.sock")).toBeNull();
});

it("closes one failed command's card, brings it back and forgets only the oldest", () => {
  const closed = dismissCommandCard(
    dismissCommandCard([], "home:tetris:build"),
    "home:tetris:test",
  );
  expect(closed).toEqual(["home:tetris:build", "home:tetris:test"]);
  expect(restoreCommandCard(closed, "home:tetris:build")).toEqual(["home:tetris:test"]);

  let many: readonly string[] = closed;
  for (let i = 0; i < 199; i++) many = dismissCommandCard(many, `home:tetris:${i}`);
  expect(many).toHaveLength(200);
  expect(many[0]).toBe("home:tetris:test");
  expect(dismissCommandCard(many, "home:tetris:test").at(-1)).toBe("home:tetris:test");
});

const lines = (text: string) => text.split("\n");

const VITEST_FAILURE = lines(` RUN  v3.2.4 /repo

 ✓ src/hooks/useProjects.test.ts (4 tests) 6ms
 ❯ src/hooks/useSwitcher.test.ts (3 tests | 1 failed) 9ms
   ✓ useSwitcher > Opens the selected project 3ms
   ✓ useSwitcher > Keeps the query 1ms
   × useSwitcher > Arrow keys with no matches 5ms
     → expected NaN to be +0 // Object.is equality

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/hooks/useSwitcher.test.ts > useSwitcher > Arrow keys with no matches
AssertionError: expected NaN to be +0 // Object.is equality

- Expected
+ Received

- 0
+ NaN

 ❯ move src/hooks/useSwitcher.ts:23:18
     21|   const next = (index + step) % count;
     22|   return next;
     23|   return index % 0;
       |                  ^
 ❯ src/hooks/useSwitcher.test.ts:17:10

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 6 passed (7)
   Start at  10:42:01
   Duration  412ms`);

const JEST_FAILURE = lines(`FAIL src/math.test.ts
  Math
    ✓ subtracts numbers (2 ms)
    ✕ adds numbers (4 ms)

  ● Math › adds numbers

    expect(received).toBe(expected) // Object.is equality

    Expected: 4
    Received: 3

      3 | test('adds numbers', () => {
    > 4 |   expect(add(1, 2)).toBe(4);
        |                     ^
      5 | });

      at Object.toBe (src/math.test.ts:4:21)

Summary of all failing tests
FAIL src/math.test.ts
  ● Math › adds numbers

    expect(received).toBe(expected) // Object.is equality

    Expected: 4
    Received: 3

      at Object.toBe (src/math.test.ts:4:21)

Test Suites: 1 failed, 1 total
Tests:       1 failed, 1 passed, 2 total
Snapshots:   0 total
Time:        0.512 s`);

const PYTEST_FAILURE =
  lines(`============================= test session starts ==============================
collected 3 items

tests/test_math.py .F.                                                   [100%]

=================================== FAILURES ===================================
___________________________________ test_add ___________________________________

    def test_add():
>       assert add(1, 2) == 4
E       assert 3 == 4
E        +  where 3 = add(1, 2)

tests/test_math.py:5: AssertionError
=========================== short test summary info ============================
FAILED tests/test_math.py::test_add - assert 3 == 4
========================= 1 failed, 2 passed in 0.12s ==========================`);

const GO_FAILURE = lines(`--- FAIL: TestAdd (0.00s)
    add_test.go:9: expected 2, got 3
FAIL
FAIL	example.com/calc	0.002s
FAIL`);

const CARGO_FAILURE = lines(`running 2 tests
test tests::it_subtracts ... ok
test tests::it_adds ... FAILED

failures:

---- tests::it_adds stdout ----

thread 'tests::it_adds' panicked at src/lib.rs:10:9:
assertion \`left == right\` failed
  left: 4
 right: 5
note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace


failures:
    tests::it_adds

test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s`);

const BUN_FAILURE = lines(`bun test v1.2.0

src/math.test.ts:
1 | test("adds", () => {
2 |   expect(add(1, 2)).toBe(4);
                        ^
error: expect(received).toBe(expected)

Expected: 4
Received: 3

      at <anonymous> (/repo/src/math.test.ts:2:21)
(fail) adds [0.50ms]
(pass) subtracts [0.03ms]

 1 pass
 1 fail
 2 expect() calls
Ran 2 tests across 1 files. [12.00ms]`);

describe("commandResultState", () => {
  it("reads live, stopped, failed and passed commands", () => {
    for (const status of ["idle", "pending", "running", "waiting"] as const) {
      expect(commandResultState({ status })).toBe("running");
    }
    expect(commandResultState({ status: "cancelled" })).toBe("stopped");
    expect(commandResultState({ status: "interrupted", exitCode: 1 })).toBe("stopped");
    expect(commandResultState({ status: "failed", exitCode: 130 })).toBe("stopped");
    expect(commandResultState({ status: "completed", exitCode: -1073741510 })).toBe("stopped");
    expect(commandResultState({ status: "failed" })).toBe("failed");
    expect(commandResultState({ status: "completed", exitCode: 1 })).toBe("failed");
    expect(commandResultState({ status: "completed", outputIndicatesFailure: true })).toBe(
      "failed",
    );
    expect(
      commandResultState({ status: "completed", output: "Process exited with exit code 2" }),
    ).toBe("failed");
    // The exit code outranks text in the output.
    expect(
      commandResultState({
        status: "completed",
        exitCode: 0,
        output: "Process exited with exit code 2",
      }),
    ).toBe("passed");
    expect(commandResultState({ status: "completed" })).toBe("passed");
  });
});

describe("commandElapsedMs", () => {
  it("measures settled commands only", () => {
    const startedAt = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
    expect(
      commandElapsedMs({
        startedAt,
        completedAt: DateTime.makeUnsafe("2026-06-20T00:00:01.250Z"),
      }),
    ).toBe(1250);
    expect(commandElapsedMs({ startedAt, completedAt: null })).toBeNull();
    expect(commandElapsedMs({ startedAt: null, completedAt: startedAt })).toBeNull();
  });
});

describe("outputLines", () => {
  it("keeps each normalized line's colours on that line", () => {
    const { text } = normalizeTerminalOutput("\u001b[31mred\nstill red\u001b[0m\nplain\n");
    const split = outputLines(text);
    expect(split).toHaveLength(3);
    const [second, third] = [split[1]!, split[2]!].map((line) =>
      terminalOutputSpans(line, TERMINAL_PALETTES.light),
    );
    expect(second).toEqual([{ text: "still red", style: { color: TERMINAL_PALETTES.light[1] } }]);
    expect(third).toEqual([{ text: "plain", style: null }]);
    expect(outputLines("")).toEqual([]);
  });
});

describe("outputLineTone", () => {
  it("marks passing and failing lines", () => {
    expect(outputLineTone("   ✓ useSwitcher > Opens the selected project 3ms")).toBe("good");
    expect(outputLineTone("ok  \texample.com/calc\t0.002s")).toBe("good");
    expect(outputLineTone("   × useSwitcher > Arrow keys with no matches 5ms")).toBe("bad");
    expect(outputLineTone("AssertionError: expected NaN to be +0")).toBe("bad");
    expect(outputLineTone("error[E0425]: cannot find value `x` in this scope")).toBe("bad");
    expect(outputLineTone("not ok 2 - adds")).toBe("bad");
    expect(outputLineTone("Errors are logged to ./log")).toBeNull();
    expect(outputLineTone(" RUN  v3.2.4 /repo")).toBeNull();
  });
});

describe("outputLinks", () => {
  it.each([
    ["src/b.ts:4 and 'my app/a.ts:3'", ["src/b.ts:4", "my app/a.ts:3"]],
    ["at run (/repo/my app/src/a.ts:3:4)", ["/repo/my app/src/a.ts:3:4"]],
    ["/usr/bin/node failed to run a.txt", ["/usr/bin/node"]],
    ["vite.config.ts(3,7): error TS2304", ["vite.config.ts:3:7"]],
    ["dial api.example.com:443", []],
    ["expect(sum(1, 2)).toBe(4);", []],
  ])("links only what reads as a path without looking it up: %s", (line, expected) => {
    expect(outputLinks(line).map((link) => link.text)).toEqual(expected);
  });
});

describe("linkedSegments", () => {
  const red = { color: "#cf222e" };
  it("groups the styled pieces of a link and leaves the rest plain", () => {
    const segments = linkedSegments(
      [
        { text: "at src/", style: null },
        { text: "a.ts:3", style: red },
        { text: " and https://x.dev", style: null },
      ],
      [
        { kind: "path", text: "src/a.ts:3", start: 3, end: 13 },
        { kind: "url", text: "https://x.dev", start: 18, end: 31 },
      ],
    );
    expect(segments).toEqual([
      { start: 0, link: null, pieces: [{ start: 0, text: "at ", style: null }] },
      {
        start: 3,
        link: { kind: "path", text: "src/a.ts:3", start: 3, end: 13 },
        pieces: [
          { start: 3, text: "src/", style: null },
          { start: 7, text: "a.ts:3", style: red },
        ],
      },
      { start: 13, link: null, pieces: [{ start: 13, text: " and ", style: null }] },
      {
        start: 18,
        link: { kind: "url", text: "https://x.dev", start: 18, end: 31 },
        pieces: [{ start: 18, text: "https://x.dev", style: null }],
      },
    ]);
  });
});

describe("testRunSummary", () => {
  it("reads a Vitest failure with its diff values and source line", () => {
    expect(testRunSummary(VITEST_FAILURE)).toEqual({
      passed: ["Opens the selected project", "Keeps the query"],
      failures: [
        {
          name: "Arrow keys with no matches",
          expected: "0",
          received: "NaN",
          message: "AssertionError: expected NaN to be +0 // Object.is equality",
          location: { path: "src/hooks/useSwitcher.ts", line: 23, column: 18 },
        },
      ],
      passedCount: 6,
      failedCount: 1,
    });
  });

  it("reads a Jest failure once despite its repeated summary", () => {
    expect(testRunSummary(JEST_FAILURE)).toEqual({
      passed: ["subtracts numbers"],
      failures: [
        {
          name: "adds numbers",
          expected: "4",
          received: "3",
          message: "expect(received).toBe(expected) // Object.is equality",
          location: { path: "src/math.test.ts", line: 4, column: 21 },
        },
      ],
      passedCount: 1,
      failedCount: 1,
    });
  });

  it("reads pytest, Go, Cargo and Bun failures", () => {
    expect(testRunSummary(PYTEST_FAILURE)).toMatchObject({
      failures: [
        {
          name: "test_add",
          expected: null,
          received: null,
          message: "assert 3 == 4",
          location: { path: "tests/test_math.py", line: 5 },
        },
      ],
      passedCount: 2,
      failedCount: 1,
    });
    expect(testRunSummary(GO_FAILURE)).toEqual({
      passed: [],
      failures: [
        {
          name: "TestAdd",
          expected: "2",
          received: "3",
          message: "expected 2, got 3",
          location: { path: "add_test.go", line: 9, column: undefined },
        },
      ],
      passedCount: null,
      failedCount: null,
    });
    expect(testRunSummary(CARGO_FAILURE)).toMatchObject({
      failures: [
        {
          name: "tests::it_adds",
          message: "assertion `left == right` failed",
          location: { path: "src/lib.rs", line: 10, column: 9 },
        },
      ],
      passedCount: 1,
      failedCount: 1,
    });
    expect(testRunSummary(BUN_FAILURE)).toEqual({
      passed: ["subtracts"],
      failures: [
        {
          name: "adds",
          expected: "4",
          received: "3",
          message: "error: expect(received).toBe(expected)",
          location: { path: "/repo/src/math.test.ts", line: 2, column: 21 },
        },
      ],
      passedCount: 1,
      failedCount: 1,
    });
  });

  it("reads nothing from output without test evidence", () => {
    expect(
      testRunSummary(
        lines(`vite v6.0.0 building for production...
✓ 41 modules transformed.
✓ built in 1.24s
× Build failed in 2ms`),
      ),
    ).toBeNull();
  });
});

describe("shownTestSummary", () => {
  const failed = testRunSummary(VITEST_FAILURE);
  const passed = testRunSummary(
    lines(` ✓ src/a.test.ts (4 tests) 6ms
 Test Files  1 passed (1)
      Tests  4 passed (4)`),
  );

  it("opens long test runs on their summary", () => {
    expect(shownTestSummary("failed", 40, failed)).toBe(failed);
    expect(shownTestSummary("passed", 40, passed)).toBe(passed);
    expect(passed).toMatchObject({ passed: [], passedCount: 4, failedCount: 0 });
  });

  it("shows the full output when the summary would hide or contradict it", () => {
    expect(shownTestSummary("failed", 10, failed)).toBeNull();
    expect(shownTestSummary("running", 40, failed)).toBeNull();
    expect(shownTestSummary("passed", 40, failed)).toBeNull();
    expect(shownTestSummary("failed", 40, passed)).toBeNull();
    expect(shownTestSummary("failed", 40, null)).toBeNull();
  });

  it("counts failures from totals before parsed failures", () => {
    expect(failedTestCount(failed)).toBe(1);
    expect(failedTestCount(passed)).toBeNull();
    expect(failedTestCount(testRunSummary(GO_FAILURE))).toBe(1);
  });
});

describe("agent text", () => {
  it("keeps the end of long output and cuts at a line start", () => {
    expect(outputExcerpt("a\nb\n\n", false)).toBe("a\nb");
    expect(outputExcerpt("a\nb", true)).toBe("[earlier output omitted]\na\nb");
    expect(outputExcerpt("", true)).toBe("");
    const long = Array.from({ length: 2_000 }, (_, index) => `line ${index}`).join("\n");
    const excerpt = outputExcerpt(long, false);
    expect(excerpt.length).toBeLessThanOrEqual(CHAT_OUTPUT_MAX_CHARS + 30);
    expect(excerpt.split("\n")[1]).toMatch(/^line \d+$/u);
    expect(excerpt.endsWith("line 1999")).toBe(true);
  });

  it("fences output so its own backticks cannot close the block", () => {
    expect(commandChatText("vp test", "ok")).toBe("```console\n$ vp test\nok\n```");
    expect(commandChatText("cat README.md", "```ts\nx\n```")).toBe(
      "````console\n$ cat README.md\n```ts\nx\n```\n````",
    );
    expect(fixCommandPrompt("vp test", 1, "FAIL")).toBe(
      "This command failed with exit code 1. Find the cause and fix it, then run the command again to confirm.\n\n```console\n$ vp test\nFAIL\n```",
    );
  });
});
