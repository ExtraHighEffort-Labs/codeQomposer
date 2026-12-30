import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { runExclusive, startRoleMove } from "./roleOperations";

describe("startRoleMove", () => {
  const start = () => {
    const history = createMemoryHistory({ initialEntries: ["/one", "/projects/a"] });
    return { history, move: startRoleMove({ history }) };
  };

  it("follows a person who stayed on the page", () => {
    expect(start().move.stillHere()).toBe(true);
  });

  it.each([
    ["Back", ({ back }: ReturnType<typeof createMemoryHistory>) => back()],
    ["another page", ({ push }: ReturnType<typeof createMemoryHistory>) => push("/two")],
    // The Overview's machine picker keeps the address and replaces its state.
    [
      "another machine",
      (history: ReturnType<typeof createMemoryHistory>) =>
        history.replace("/projects/a", { projectOverview: "b" } as never),
    ],
  ])("leaves someone who chose %s where they are", (_name, leave) => {
    const { history, move } = start();
    leave(history);
    expect(move.stillHere()).toBe(false);
  });

  it("gives way to a role opened later from the same page", () => {
    const { history, move } = start();
    const later = startRoleMove({ history });
    expect([move.stillHere(), move.isLatest()]).toEqual([false, false]);
    expect(later.stillHere()).toBe(true);
  });
});

describe("runExclusive", () => {
  it("runs one operation at a time and lets go when one throws", async () => {
    const held = new Set<string>();
    const runs: string[] = [];
    const first = Promise.withResolvers<void>();
    const running = runExclusive(held, "lead", () => first.promise);
    await runExclusive(held, "lead", async () => void runs.push("while busy"));
    expect(runs).toEqual([]);
    first.reject(new Error("The dialog closed."));
    await expect(running).rejects.toThrow("The dialog closed.");
    await runExclusive(held, "lead", async () => void runs.push("after"));
    expect(runs).toEqual(["after"]);
  });
});
