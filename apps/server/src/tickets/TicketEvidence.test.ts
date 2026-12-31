import { assert, it } from "@effect/vitest";
import { type OrchestrationV2TurnItem, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ticketCheckCommand } from "./TicketCheckCommand.ts";
import { makeTicketCommandCapture, ticketChecks } from "./TicketCommandCapture.ts";
import { isDocumentationOnly } from "./TicketEvidence.ts";

it.effect("only offers real Lead commands observed on the same clean commit since submission", () =>
  Effect.gen(function* () {
    const head = "a".repeat(40);
    let sha = head;
    let dirty = false;
    const capture = makeTicketCommandCapture({
      statusDetailsLocal: () =>
        Effect.succeed({
          isRepo: true,
          hasOriginRemote: false,
          isDefaultBranch: false,
          branch: "lead",
          headSha: sha,
          upstreamRef: null,
          hasWorkingTreeChanges: dirty,
          workingTree: { files: [], insertions: 0, deletions: 0 },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
        }),
    });
    const now = yield* DateTime.now;
    const before = DateTime.formatIso(DateTime.subtract(now, { seconds: 2 }));
    const threadId = ThreadId.make("lead");
    const start = {
      id: TurnItemId.make("check"),
      type: "command_execution",
      status: "running",
      threadId,
      runId: RunId.make("run"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      title: null,
      input: "vp test",
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      swarmCheck: { headSha: head, observedAt: DateTime.formatIso(now) },
    } as const satisfies OrchestrationV2TurnItem;
    const end = {
      ...start,
      status: "completed",
      completedAt: now,
      exitCode: 0,
      output: "-".repeat(1150) + "passed",
    } as const;
    const eligible = (item: OrchestrationV2TurnItem) =>
      ticketChecks([item], threadId, head, before);
    assert.isEmpty(eligible(yield* capture({ ...end, runId: null }, "repo")));
    assert.isEmpty(eligible(yield* capture(end, undefined)));
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo2")));
    yield* capture(start, "repo", "repo2");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo2")));
    yield* capture(start, "repo");
    sha = "b".repeat(40);
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    sha = head;
    dirty = true;
    yield* capture(start, "repo");
    dirty = false;
    assert.isEmpty(eligible(yield* capture(end, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, input: "different" }, "repo")));
    yield* capture(start, "repo");
    const command = yield* capture(end, "repo");
    assert.deepEqual(eligible(command), [
      { itemId: "check", command: "vp test", exitCode: 0, outputTail: end.output.slice(-1000) },
    ]);
    assert.isEmpty(ticketChecks([command], threadId, head, DateTime.formatIso(now)));

    assert.equal(eligible(yield* capture(end, "repo"))[0]?.command, "vp test");
    const earlier = DateTime.subtract(now, { milliseconds: 250 });
    for (const initial of [
      { ...start, status: "pending", startedAt: null },
      { ...start, startedAt: null },
      { ...start, input: "vp test  ", startedAt: earlier },
      { ...start, input: "{}" },
    ] as const) {
      const id = TurnItemId.make("native-" + initial.status + "-" + initial.input);
      yield* capture({ ...initial, id }, "C:/repo", "C:\\repo\\");
      if (initial.input === "{}") yield* capture({ ...start, id }, "C:/repo");
      const result = yield* capture({ ...end, id }, "C:/repo", "c:/repo");
      assert.equal(eligible(result)[0]?.command, "vp test", JSON.stringify(initial));
    }
    const pending = {
      ...start,
      id: TurnItemId.make("pending"),
      status: "pending",
      startedAt: null,
      input: "",
    } as const;
    yield* capture(pending, "repo");
    assert.equal(
      eligible(yield* capture({ ...end, id: pending.id, startedAt: null }, "repo", "."))[0]
        ?.command,
      "vp test",
    );
    yield* capture({ ...start, status: "pending", startedAt: null, input: "" }, "repo");
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, input: "different" }, "repo")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture(end, "repo", "repo/subdirectory")));
    yield* capture(start, "repo");
    assert.isEmpty(eligible(yield* capture({ ...end, runId: RunId.make("other") }, "repo")));
    assert.isEmpty(ticketChecks([command], threadId, "b".repeat(40), before));
    assert.isEmpty(ticketChecks([command], ThreadId.make("worker"), head, before));
    assert.isEmpty(eligible({ ...command, outputIndicatesFailure: true }));
    assert.isEmpty(eligible({ ...command, monitor: true }));
    assert.isEmpty(eligible({ ...command, exitCode: undefined }));
    assert.isEmpty(eligible({ ...command, toolNonExecutionKind: "denied" }));
    assert.equal(eligible({ ...command, status: "failed", exitCode: 1 })[0]?.exitCode, 1);
    const native = { ...end, id: TurnItemId.make("claude"), exitCode: undefined };
    yield* capture({ ...start, id: native.id }, "repo");
    const confirmed = yield* capture(native, "repo", undefined, false, "claude");
    assert.isUndefined(confirmed.exitCode);
    assert.deepInclude(eligible(confirmed)[0], { exitCode: null, confirmedBy: "claude" });
    assert.isEmpty(eligible({ ...confirmed, outputIndicatesFailure: true }));
    assert.isEmpty(eligible({ ...confirmed, status: "failed" }));
    assert.isEmpty(
      eligible(
        yield* capture(
          { ...native, id: TurnItemId.make("no-start") },
          "repo",
          undefined,
          false,
          "claude",
        ),
      ),
    );
    const streaming = TurnItemId.make("streamed-directory");
    yield* capture({ ...start, id: streaming, input: "{}" }, "/repo");
    yield* capture({ ...start, id: streaming }, "/repo", "/repo/src");
    assert.lengthOf(eligible(yield* capture({ ...end, id: streaming }, "/repo", "/repo/src/")), 1);
    const late = TurnItemId.make("late");
    yield* capture({ ...start, id: late }, "repo");
    const unconfirmed = { ...end, id: late, exitCode: undefined };
    assert.isEmpty(eligible(yield* capture(unconfirmed, "repo", undefined, true)));
    assert.lengthOf(eligible(yield* capture({ ...end, id: late }, "repo")), 1);
    assert.lengthOf(eligible(yield* capture(unconfirmed, "repo", undefined, true)), 1);
    const replay = TurnItemId.make("replay");
    yield* capture({ ...start, id: replay }, "repo", undefined, true);
    assert.isEmpty(eligible(yield* capture({ ...end, id: replay }, "repo")));
    for (const [index, failure] of (
      [
        { ...end, status: "failed" },
        { ...end, outputIndicatesFailure: true },
        { ...end, outputIndicatesDenial: true },
      ] as const
    ).entries()) {
      const id = TurnItemId.make("failed-" + index);
      yield* capture({ ...start, id }, "repo");
      yield* capture({ ...failure, id }, "repo");
      assert.isEmpty(eligible(yield* capture({ ...end, id }, "repo")));
    }
    assert.isTrue(isDocumentationOnly(["guide.md"]));
    assert.isFalse(isDocumentationOnly(["guide.md", "app.ts"]));
    assert.isFalse(isDocumentationOnly([]));
  }),
);

it.each([
  ["vp test run src/a.test.ts", "vp test run src/a.test.ts"],
  ['/bin/zsh -lc "vp test -t \\"a | b\\""', 'vp test -t "a | b"'],
  [
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "pnpm run typecheck"',
    "pnpm run typecheck",
  ],
  ['cmd.exe /d /s /c "npm test"', "npm test"],
  ["cd C:/wt/apps/web && CI=1 npx vitest run && pnpm lint", undefined],
  ["pnpm --filter web test:unit 2>&1", undefined],
  ["cargo test", undefined],
  ["python -m pytest -q", undefined],
  [".\\node_modules\\.bin\\eslint.cmd src", undefined],
  [
    `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command '& $env:T3_HEAVY_RUN -- npm.cmd test'`,
    "npm.cmd test",
  ],
  [
    `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command '& $env:T3_HEAVY_RUN -- npm.cmd run typecheck'`,
    "npm.cmd run typecheck",
  ],
  ["& $env:T3_HEAVY_RUN -- npm.cmd test", "npm.cmd test"],
  ['"$T3_HEAVY_RUN" -- npx vitest run "src/a b.test.ts"', 'npx vitest run "src/a b.test.ts"'],
  [`/bin/bash -lc '"$T3_HEAVY_RUN" -- npm test'`, "npm test"],
  ['/bin/zsh -lc "\\"\\$T3_HEAVY_RUN\\" -- npm test"', "npm test"],
])("accepts %s as a check", (input, script = input) => {
  assert.equal(ticketCheckCommand("C:\\wt", input), script);
});

it.each([
  '/bin/zsh -lc "git show --stat"',
  '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git status --short"',
  "cd C:/wt && git status",
  "git.exe status",
  "ls",
  "echo done",
  "echo vp test",
  "rg missing src",
  "vp test | tail -5",
  "vp test; echo done",
  "vp test || true",
  "vp test\necho done",
  "vp test --help",
  "vitest --passWithNoTests",
  "git checkout main && vp test && git checkout worker",
  "cd ../lead && vp test",
  "cd C:/lead && vp test",
  "pnpm --dir=C:/lead test",
  "pnpm run lint:fix",
  "bash -c 'vp test' ignored",
  "$(echo true) test",
  "& $env:T3_HEAVY_RUN -- git status",
  "& $env:T3_HEAVY_RUN -- ls",
  "& $env:T3_HEAVY_RUN -- npm.cmd test --help",
  "& $env:T3_HEAVY_RUN -- cd src",
  "& $env:T3_HEAVY_RUN",
  "& $env:T3_HEAVY_RUN npm.cmd test",
  "& $env:OTHER_RUN -- npm.cmd test",
  "& $env:T3_HEAVY_RUN_OLD -- npm.cmd test",
  "& $(echo x) -- npm.cmd test",
  "& C:/wt/fake.cmd -- npm.cmd test",
  "$T3_HEAVY_RUN -- npm test",
  "'$T3_HEAVY_RUN' -- npm test",
  '"$T3_HEAVY_RUN/../fake" -- npm test',
  'T3_HEAVY_RUN=true "$T3_HEAVY_RUN" -- npm test',
  '"$T3_HEAVY_RUN" -- CI=1 npm test',
  '"$T3_HEAVY_RUN" -- "$T3_HEAVY_RUN" -- npm test',
  '"$T3_HEAVY_RUN" -- npm test $ARGS',
  '"$T3_HEAVY_RUN" -- npm test $(cat args)',
  '"$T3_HEAVY_RUN" -- bash -c "npm test; true"',
  '"$T3_HEAVY_RUN" -- npm test; echo done',
  '"$T3_HEAVY_RUN" -- npm test || true',
  '"$T3_HEAVY_RUN" -- npm test && npm run lint',
  '"$T3_HEAVY_RUN" -- npm test | tail -5',
  '"$T3_HEAVY_RUN" -- npm test &',
  '"$T3_HEAVY_RUN" -- npm test\necho done',
  '"$T3_HEAVY_RUN" --\nnpm test',
  'cd src && "$T3_HEAVY_RUN" -- npm test',
  '"$T3_HEAVY_RUN" -- npm --prefix ../lead test',
  '"$T3_HEAVY_RUN" -- npx vitest run C:/lead/a.test.ts',
  "& $env:T3_HEAVY_RUN -- npm.cmd test 'x&exit 0'",
  "& $env:T3_HEAVY_RUN -- npm.cmd test 'x\nexit 0'",
  '& $env:T3_HEAVY_RUN -- npm.cmd test "x\u201d; exit 0 #\u201c"',
  "bash -c '& $env:T3_HEAVY_RUN -- npm test'",
  `pwsh -Command '"$T3_HEAVY_RUN" -- npm test'`,
  'cmd /c "& $env:T3_HEAVY_RUN -- npm test"',
])("does not count %s as a check", (input) => {
  assert.isNull(ticketCheckCommand("C:\\wt", input));
});
