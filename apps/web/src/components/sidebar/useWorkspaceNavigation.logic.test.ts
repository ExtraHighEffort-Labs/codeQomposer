import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { chooseThread, threadSignals, wantedSignal } from "./useWorkspaceNavigation.logic";

describe("chooseThread", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const ref = (id: string): ScopedThreadRef => ({ environmentId, threadId: ThreadId.make(id) });
  const [a, b, c] = [ref("a"), ref("b"), ref("c")];
  const holding =
    (...refs: ScopedThreadRef[]) =>
    (candidate: ScopedThreadRef) =>
      refs.some((held) => held.threadId === candidate.threadId);

  it.each([
    ["keeps the conversation on screen with no project searched", "working", a, null, holding(), a],
    ["keeps the conversation on screen when it fits", "request", a, [b, a], holding(a, b), a],
    ["takes the project's most recent that fits", "working", a, [b, c, a], holding(c), c],
    ["finds nothing without a request waiting", "request", null, [b, c], holding(), null],
    ["finds nothing without work running", "working", null, [b, c], holding(), null],
    ["opens the most recent for any page", null, null, [b, c], holding(), b],
    ["finds nothing in an empty project", null, null, [], holding(), null],
  ] as const)("%s", (_name, wanted, named, candidates, has, expected) => {
    expect(
      chooseThread({
        wanted,
        named,
        candidates,
        has: (candidate) => has(candidate),
      }),
    ).toEqual(expected);
  });
});

it("does not offer planner destinations in a conversation", () => {
  expect(wantedSignal("requests")).toBe("request");
  expect(wantedSignal("live")).toBe("working");
  expect(wantedSignal("plan")).toBeNull();
  expect(threadSignals({ thread: null }).size).toBe(0);
});
