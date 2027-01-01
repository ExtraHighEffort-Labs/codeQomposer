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
});
