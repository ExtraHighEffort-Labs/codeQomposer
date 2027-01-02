import { expect, it } from "@effect/vitest";
import {
  KnowledgeNoteId,
  ProjectId,
  RoleSlug,
  ThreadId,
  type RoleHandoff,
} from "@t3tools/contracts";

import { repeatedHandoff } from "./CollaborationLoop.ts";

type Hop = readonly [route: string, summary: string, extra?: Partial<RoleHandoff>];

const handoff = ([route, summary, extra]: Hop, index: number): RoleHandoff => {
  const [source = "", target = ""] = route.split(">");
  return {
    projectId: ProjectId.make("project:loop"),
    threadId: ThreadId.make(`thread:${source}`),
    id: `handoff:${index}`,
    sourceRoleId: RoleSlug.make(source),
    targetRoleId: RoleSlug.make(target),
    summary,
    origin: "agent",
    status: "sent",
    autoApproved: true,
    targetThreadId: ThreadId.make(`thread:${target}`),
    createdAt: "2026-01-01T00:00:00.000Z",
    read: true,
    ...extra,
  };
};

/** Whether the last hop pauses. Hops read oldest first. */
const pauses = (hops: readonly Hop[], madeProgress?: (handoff: RoleHandoff) => boolean) => {
  const [candidate, ...recent] = hops.map(handoff).toReversed();
  return repeatedHandoff(candidate!, recent, madeProgress);
};

const byPerson = { autoApproved: undefined } as unknown as Partial<RoleHandoff>;
const review: Hop = ["lead>design", "Please review the header."];
const fix: Hop = ["design>lead", "Fix the spacing, then hand back."];
const passed: Hop = ["design>lead", "The D2 build is good to go."];
const commit = (commitSha: string): Partial<RoleHandoff> => ({ commitSha });
const note = (id: string): Partial<RoleHandoff> => ({ noteIds: [KnowledgeNoteId.make(id)] });

it.each<readonly [string, readonly Hop[]]>([
  ["the same message back to back", [review, ["lead>design", "please  review the **header**"]]],
  ["a message a person dismissed", [["lead>design", review[1], { status: "dismissed" }], review]],
  ["a full round trip that repeats", [review, fix, review, fix]],
  [
    "a cycle of several different messages",
    [
      review,
      fix,
      ["lead>design", "Check again."],
      ["design>lead", "Still off."],
      review,
      fix,
      ["lead>design", "Check again."],
      ["design>lead", "Still off."],
    ],
  ],
  [
    "a loop through three roles",
    [
      ["a>b", "x"],
      ["b>c", "y"],
      ["c>a", "z"],
      ["a>b", "x"],
      ["b>c", "y"],
      ["c>a", "z"],
    ],
  ],
  [
    "courtesies in different words",
    [
      review,
      ["design>lead", "Thanks!"],
      ["lead>design", "You're welcome"],
      ["design>lead", "Great work"],
    ],
  ],
  [
    "waiting and acknowledgements in different words",
    [
      review,
      ["design>lead", "Standing by for your next update."],
      ["lead>design", "Okay, waiting on you."],
      ["design>lead", "Got it, nothing further from me."],
    ],
  ],
  [
    "a commit both roles already cited",
    [
      ["lead>design", review[1], commit("abcdef1")],
      ["design>lead", fix[1], commit("ABCDEF1234")],
      ["lead>design", review[1], commit("abcdef12")],
      ["design>lead", fix[1], commit("abcdef1")],
    ],
  ],
  ["a loop beside other roles' progress", [review, fix, review, ["qa>docs", "New results."], fix]],
  ["a request its recipient just passed", [review, passed, review]],
  [
    "a bare second look after a pass",
    [
      review,
      ["design>lead", "Review passed, no defects found. 42/42 tests pass."],
      ["lead>design", "Thanks! Please review it again."],
    ],
  ],
  [
    "a second look at a commit that passed with evidence",
    [
      ["lead>qa", "Test the header.", commit("abcdef1")],
      ["qa>lead", "QA passed. Focus and spacing hold at 390px.", commit("abcdef1")],
      ["lead>qa", "Please re-test the header.", commit("ABCDEF1234")],
    ],
  ],
])("pauses %s", (_, hops) => {
  expect(pauses(hops)).toBe(true);
});

it.each<readonly [string, readonly Hop[]]>([
  ["a first handoff", [review]],
  ["the same request to another role", [review, ["lead>qa", review[1]]]],
  ["a request repeated after a new reply", [review, fix, review]],
  [
    "steps that differ by a number",
    [
      ["a>b", "Build step 3"],
      ["b>a", "Next"],
      ["a>b", "Build step 4"],
      ["b>a", "Next"],
    ],
  ],
  [
    "acknowledgements that carry a real step",
    [
      ["design>lead", "Got it, waiting on the header tokens."],
      ["lead>design", "Okay, update the spacing next."],
      ["design>lead", "Noted, nothing further except two failing tests."],
    ],
  ],
  [
    "thanks for a task reported done in a few words",
    [
      ["lead>design", "Thanks!"],
      ["design>lead", "Okay, all done."],
      ["lead>design", "Thanks!"],
    ],
  ],
  [
    "a task reported done in a few words after courtesies",
    [
      ["design>lead", "Thanks!"],
      ["lead>design", "You are welcome."],
      ["design>lead", "Fixed it, looks good."],
    ],
  ],
  [
    "a repeat with a new commit",
    [
      ["lead>design", review[1], commit("abcdef1")],
      ["lead>design", review[1], commit("1234567")],
    ],
  ],
  ["a repeat with a new note", [review, ["lead>design", review[1], note("notes/plan.md")]]],
  [
    "a reply to a repeat that carried new work",
    [review, fix, ["lead>design", review[1], commit("abcdef1")], fix],
  ],
  [
    "new work that arrived through a third role",
    [review, fix, ["qa>lead", "Two tests fail."], review, fix],
  ],
  [
    "QA's first pass after a reviewer's, on one commit",
    [
      ["lead>design", review[1], commit("abcdef1")],
      ["design>lead", "Review passed.", commit("abcdef1")],
      ["lead>qa", "Test the header.", commit("abcdef1")],
      ["qa>lead", "QA passed. Focus and spacing hold.", commit("abcdef1")],
    ],
  ],
  ["the same pass for a later request", [review, passed, ["lead>design", "D3 is ready."], passed]],
  [
    "the same pass after the sender calls it ready",
    [review, passed, ["lead>design", "D2 is good to go."], passed],
  ],
  ["the remaining checks to another role after a pass", [review, passed, ["lead>qa", review[1]]]],
  [
    "new checks to the role that passed",
    [review, passed, ["lead>design", "Check touch sizes too."]],
  ],
  [
    "a passed request with a new commit",
    [
      ["lead>design", review[1], commit("abcdef1")],
      ["design>lead", "Approved.", commit("abcdef1")],
      ["lead>design", review[1], commit("1234567")],
    ],
  ],
  [
    "a second look at checks a pass left open",
    [
      ["lead>qa", "Test the header.", commit("abcdef1")],
      ["qa>lead", "QA passed. Mobile is open, no device is connected.", commit("abcdef1")],
      ["lead>qa", "Please test it again.", commit("abcdef1")],
    ],
  ],
  ["a request again after other news", [review, passed, ["qa>lead", "Two tests fail."], review]],
  [
    "a request again after a pass a person sent",
    [review, ["design>lead", passed[1], byPerson], review],
  ],
  ...[
    "Review passed. Add a test for long titles.",
    "Review passed. No tests pass.",
    "Review passed. 12/42 tests pass.",
    "Good to go?",
  ].map((reply): readonly [string, readonly Hop[]] => [
    `a request again after "${reply}"`,
    [review, ["design>lead", reply], review],
  ]),
])("sends %s", (_, hops) => {
  expect(pauses(hops)).toBe(false);
});

it("never pauses a long chain whose steps differ", () => {
  const hops = Array.from({ length: 40 }, (_, step): Hop => [
    step % 2 === 0 ? "lead>design" : "design>lead",
    `Finish part ${step}.`,
  ]);
  expect(hops.filter((_, step) => pauses(hops.slice(0, step + 1)))).toEqual([]);
});

it("resumes a paused loop for one round trip after a person approves it", () => {
  const approved: Hop[] = [review, fix, review, ["design>lead", fix[1], byPerson]];
  expect(pauses([...approved, review])).toBe(false);
  expect(pauses([...approved, review, fix])).toBe(true);
});

it("counts progress that no handoff cites", () => {
  const hops = [review, fix, review, fix];
  expect(pauses(hops, ({ id }) => id === "handoff:3")).toBe(false);
  expect(pauses(hops, ({ id }) => id === "handoff:2")).toBe(false);
  expect(pauses(hops, ({ id }) => id === "handoff:0")).toBe(true);

  const thanks: Hop = ["lead>design", "Thanks!"];
  const courtesies: Hop[] = [thanks, ["design>lead", "You are welcome."], thanks];
  expect(pauses(courtesies, ({ id }) => id === "handoff:0")).toBe(true);

  const passedTwice = [review, passed, review];
  expect(pauses(passedTwice, ({ id }) => id === "handoff:2")).toBe(false);
  expect(pauses(passedTwice, ({ id }) => id === "handoff:1")).toBe(false);
  expect(pauses(passedTwice, ({ id }) => id === "handoff:0")).toBe(true);
});
