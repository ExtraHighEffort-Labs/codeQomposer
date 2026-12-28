import { assert, expect, it } from "@effect/vitest";
import {
  RunId,
  ThreadId,
  type TicketRecord,
  type TicketState,
  type TicketWalkthroughTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as PreviewVersionsTestkit from "../preview/PreviewVersions.testkit.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { makeTicketWalkthrough, walkthroughHunks, walkthroughSteps } from "./TicketWalkthrough.ts";

const record = (id: string, checklist: readonly string[]): TicketRecord => ({
  id,
  title: "Dates",
  task: "Parse dates",
  checklist: checklist.map((text) => ({ text, done: true })),
  dependsOn: [],
  mode: "code",
  isolation: "worktree",
  status: "verified",
  specVersion: 1,
  verifiedSpecVersion: 1,
  fixes: 0,
});

const patch = (path: string, line: string) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -4,2 +4,3 @@ export\n context\n+${line}\n end\n`;

const task = (ticketId: string, diff: string): TicketWalkthroughTask => ({
  ticketId,
  title: "Dates",
  headSha: "abc1234def",
  checks: [{ itemId: "check", command: "vp test", exitCode: 0, outputTail: "passed" }],
  files: Array.from(walkthroughHunks(diff, ticketId, false), ([path, file]) => ({ path, ...file })),
  snapshots: [],
  gaps: [],
});

it("links requirements only where their words name the change, and says when nothing does", () => {
  const spec = [
    "# Parser",
    "Read dates safely.",
    "- Leap years work.",
    "- Change `parseOffset`",
    "  for UTC input",
    "- Update src/view/index.ts:12.",
    "- Update index.ts",
    "- Keep T-2 small",
    "- Feel fast",
  ].join("\n");
  const { requirementSteps, criterionSteps, skipped } = walkthroughSteps(
    spec,
    [record("T-1", ["leap years work"]), record("T-2", ["Show `parseOffsets`"])],
    [
      task("T-1", patch("src/dates/index.ts", "parseOffset(value)")),
      task("T-2", patch("src/view/index.ts", "parseOffsets(value)")),
    ],
  );
  const first = { ticketId: "T-1", path: "src/dates/index.ts" };
  const second = { ticketId: "T-2", path: "src/view/index.ts" };
  expect(requirementSteps.map(({ line, link, targets }) => ({ line, link, targets }))).toEqual([
    { line: 3, link: "criterion", targets: [first] },
    { line: 4, link: "named", targets: [{ ...first, hunkId: "T-1:1:1" }] },
    { line: 6, link: "named", targets: [second] },
    { line: 7, link: "none", targets: [] },
    { line: 8, link: "task", targets: [second] },
    { line: 9, link: "none", targets: [] },
  ]);
  expect(requirementSteps[1]).toMatchObject({
    title: "Change `parseOffset` for UTC input",
    section: "Parser",
  });
  expect(requirementSteps[0]?.why).toContain("1 check passed for the full task T-1 on abc1234.");
  expect(criterionSteps.map(({ link, targets }) => ({ link, targets }))).toEqual([
    { link: "task", targets: [first] },
    { link: "named", targets: [{ ...second, hunkId: "T-2:1:1" }] },
  ]);
  expect(skipped).toBe(1);
});

it("links paraphrased requirements to one task's new lines and refuses to choose between two", () => {
  const cart = { ...record("T-1", ["Cart displays the shipping cost"]), title: "Cart totals" };
  const email = { ...record("T-2", ["Email lists the refund cost"]), title: "Receipt email" };
  const label = '<Row label="Shipping cost" value={shippingCost} />';
  const first = {
    ...task("T-1", `${patch("src/cart.tsx", label)}@@ -20,1 +21,0 @@\n-Add to crate\n`),
    summary: "Tidied imports. Added a row with the shipping cost to the cart.",
  };
  const second = task("T-2", patch("src/product.tsx", "<Button>Add to Crate</Button>"));
  const spec = [
    "- Shoppers see shipping costs before paying",
    "- Every product has an “Add to crate” button",
    "- Refund cost totals are rounded",
    "- Search feels fast",
  ].join("\n");
  const { requirementSteps } = walkthroughSteps(spec, [cart, email], [first, second]);
  const shipping = { ticketId: "T-1", path: "src/cart.tsx", hunkId: "T-1:1:1" };
  expect(requirementSteps.map(({ link, targets }) => ({ link, targets }))).toEqual([
    { link: "similar", targets: [shipping] },
    {
      link: "named",
      targets: [{ ticketId: "T-2", path: "src/product.tsx", hunkId: "T-2:1:1" }],
    },
    { link: "none", targets: [] },
    { link: "none", targets: [] },
  ]);
  const [paraphrased, , ambiguous] = requirementSteps;
  expect(paraphrased?.why).toContain(`src/cart.tsx line 5 adds “${label}”.`);
  expect(paraphrased?.why).toContain(
    "T-1’s worker reported “Added a row with the shipping cost to the cart.”",
  );
  expect(ambiguous?.why).toContain("T-1, T-2 each match its words");

  // In a walkthrough of T-2 alone, T-1 is still the better match.
  const alone = walkthroughSteps(spec, [email], [second], [cart]);
  expect(alone.requirementSteps.map(({ link }) => link)).toEqual(["none", "named", "none", "none"]);
});

it("drops the partial last hunk when Git stopped at the read limit", () => {
  const diff = `${patch("a.ts", "one")}${patch("b.ts", "two")}@@ -20 +21 @@\n-ol`;
  const files = walkthroughHunks(diff, "T-1", true);
  expect(files.get("a.ts")?.note).toBeUndefined();
  expect(files.get("b.ts")).toMatchObject({
    additions: 1,
    deletions: 0,
    hunks: [{ oldStart: 4, oldLines: 2, newStart: 4, newLines: 3 }],
  });
  expect(files.get("b.ts")?.note).toContain("too large");
});

it.effect("shows the verified commit, not later commits or uncommitted edits", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-walkthrough-" });
    const exec = (...args: string[]) =>
      git.execute({ cwd, operation: "test.swarm", args }).pipe(Effect.map((v) => v.stdout.trim()));
    const write = (content: string) => fs.writeFileString(path.join(cwd, "dates.ts"), content);
    const commit = Effect.fn("test.commit")(function* (content: string) {
      yield* write(content);
      yield* exec("add", "--", "dates.ts");
      yield* exec(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "change",
      );
      return yield* exec("rev-parse", "HEAD");
    });
    yield* exec("init", "-b", "main");
    const base = yield* commit("original\n");
    const head = yield* commit("verified\n");
    yield* commit("later\n");
    yield* write("uncommitted\n");

    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);
    const lead = makeThread(ThreadId.make("lead"), now, { worktreePath: cwd });
    const runId = RunId.make("run");
    const ticket: TicketRecord = {
      ...record("T-1", ["Dates parse"]),
      reviewBaseSha: base,
      verification: {
        headSha: head,
        submittedRunId: runId,
        verifiedAt: at,
        checks: [{ itemId: "check", command: "vp test", exitCode: 0, outputTail: "passed" }],
        files: ["dates.ts", "reverted.ts"],
      },
    };
    const board = {
      threadId: lead.id,
      projectId: lead.projectId,
      runId,
      revision: 1,
      autoDispatch: true,
      paused: false,
      spec: { version: 1, content: "Dates" },
      tickets: [ticket],
      messages: [],
      createdAt: at,
      updatedAt: at,
    } satisfies TicketState;
    const build = yield* makeTicketWalkthrough;
    const { walkthrough: result, complete } = yield* build(board, [ticket], undefined, lead, cwd);
    const [shown] = result.tasks;
    assert(shown);
    // The Lead thread is missing here, which must not be saved as if there were no designs.
    expect(complete).toBe(false);
    expect(shown).toMatchObject({ baseSha: base, headSha: head });
    expect(shown.files[0]?.hunks[0]?.patch).toContain("-original\n+verified");
    expect(shown.files[1]).toMatchObject({ path: "reverted.ts", hunks: [] });
    expect(result.steps[0]).toMatchObject({ link: "task", ticketIds: ["T-1"] });

    const gone = { ...ticket, reviewBaseSha: "0".repeat(40) };
    const { walkthrough: missing } = yield* build(
      { ...board, tickets: [gone] },
      [gone],
      undefined,
      lead,
      cwd,
    );
    expect(missing.tasks[0]?.files[0]?.hunks).toEqual([]);
    expect(missing.tasks[0]?.gaps.join(" ")).toContain("recorded commits are missing");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(DesignFixtures.layerUnused, PreviewVersionsTestkit.layerEmpty()).pipe(
        Layer.provideMerge(makeMcpTestBaseLayer({ name: "swarm-walkthrough" })),
      ),
    ),
  ),
);
