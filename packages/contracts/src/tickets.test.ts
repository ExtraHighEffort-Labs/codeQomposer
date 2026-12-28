import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import {
  isTicketSettled,
  ticketHold,
  ticketOverlaps,
  type TicketRecord,
  ticketScopePath,
  TicketState,
} from "./tickets.ts";

const decodeBoard = Schema.decodeUnknownEffect(TicketState);
const ticket: TicketRecord = {
  id: "T-1",
  title: "Importer",
  task: "Import the file",
  checklist: [{ text: "Parse", done: false }],
  dependsOn: [],
  mode: "code",
  isolation: "shared",
  status: "queued",
  specVersion: 1,
  fixes: 0,
  scope: ["src/app"],
};

it.effect("a board saved before task edits, receipts and reconciliation still decodes", () =>
  Effect.gen(function* () {
    const board = {
      threadId: "lead",
      projectId: "project",
      runId: "run",
      revision: 9,
      autoDispatch: true,
      paused: false,
      spec: { version: 2, content: "Import", artifactId: "artifact", artifactVersion: 1 },
      tickets: [
        {
          id: "T-1",
          title: "Importer",
          task: "Import the file",
          checklist: [{ text: "Parse", done: true }],
          dependsOn: [],
          mode: "code",
          isolation: "worktree",
          status: "verified",
          specVersion: 2,
          dispatchedSpecVersion: 1,
          fixes: 1,
          taskId: "task",
          childThreadId: "child",
          worktree: "/checkout",
          summary: "Imported",
          submittedRunId: "import-run",
          evidence: "Checked rows",
        },
      ],
      messages: [
        {
          id: "message-9",
          ticketId: "T-1",
          from: "lead",
          text: "Checked rows",
          createdAt: "2026-12-25T00:00:00.000Z",
        },
      ],
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };
    const decoded = yield* decodeBoard(board);
    assert.deepEqual<unknown>(decoded, board);
    assert.isTrue(isTicketSettled(2, decoded.tickets[0]!));
  }),
);

it("accepts only scopes inside the repository and saves one spelling of each", () => {
  const cases = [
    ["src/app/form.ts", "src/app/form.ts"],
    [" ./src\\app/** ", "src/app"],
    ["*", "."],
    ["src/../../other", null],
    ["/etc", null],
    ["C:\\other", null],
    ["src/*.ts", null],
  ] as const;
  for (const [value, expected] of cases) assert.strictEqual(ticketScopePath(value), expected);
});

it("holds a shared task only behind a running shared task that changes the same files", () => {
  const running: TicketRecord = {
    ...ticket,
    id: "T-2",
    status: "working",
    childThreadId: ThreadId.make("child"),
    scope: ["SRC/app/form.ts"],
  };
  const { childThreadId: _childThreadId, ...unstarted } = running;
  const rework = { specVersion: 1, reason: "T-1 changed", review: true, sent: false };
  const cases = [
    { label: "running", other: running, overlaps: true, holds: true },
    { label: "not started", other: unstarted, overlaps: true, holds: false },
    { label: "waiting for a recheck", other: { ...running, rework }, overlaps: true, holds: false },
    {
      label: "own worktree",
      other: { ...running, isolation: "worktree" as const },
      overlaps: true,
      holds: false,
    },
    {
      label: "sibling folder",
      other: { ...running, scope: ["src/application"] },
      overlaps: false,
      holds: false,
    },
    {
      label: "verified",
      other: { ...running, status: "verified" as const },
      overlaps: false,
      holds: false,
    },
  ];
  for (const { label, other, overlaps, holds } of cases) {
    const board: readonly TicketRecord[] = [ticket, other];
    const expected = overlaps ? [{ ticket: other, paths: other.scope }] : [];
    assert.deepEqual<unknown>(ticketOverlaps(board, ticket), expected, label);
    assert.strictEqual(ticketHold(board, ticket)?.ticket.id, holds ? "T-2" : undefined, label);
  }
});

it("counts a verified result only for the spec version it covers", () => {
  const cases = [
    [{ status: "verified", specVersion: 3 }, true],
    [{ status: "verified", specVersion: 2 }, false],
    [{ status: "verified", specVersion: 1, verifiedSpecVersion: 3 }, true],
    [{ status: "verified", specVersion: 3, verifiedSpecVersion: 2 }, false],
    [
      { status: "verified", specVersion: 1, verifiedSpecVersion: 1, unaffectedAtSpecVersion: 3 },
      true,
    ],
    [{ status: "reviewing", specVersion: 1, unaffectedAtSpecVersion: 3 }, false],
  ] as const;
  for (const [value, expected] of cases) {
    assert.strictEqual(isTicketSettled(3, value), expected, JSON.stringify(value));
  }
});
