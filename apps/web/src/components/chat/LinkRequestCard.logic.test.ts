import { describe, expect, it } from "vite-plus/test";

import { linkRequestProgress } from "./LinkRequestCard.logic";

const located = {
  pickMachine: true,
  asksAddress: false,
  useExisting: false,
  machineReady: true,
  ready: true,
} as const;

describe("link request progression", () => {
  it("requires a destination and explicit review before a new link", () => {
    const empty = { ...located, machineReady: false, ready: false };
    expect(linkRequestProgress({ ...empty, step: "intro" }).next).toBe("machine");
    expect(linkRequestProgress({ ...empty, step: "machine" }).next).toBeUndefined();
    expect(linkRequestProgress({ ...located, step: "machine" })).toMatchObject({
      next: "access",
      previous: "intro",
      index: 1,
      count: 3,
    });
    expect(linkRequestProgress({ ...located, step: "access" }).next).toBe("review");
    expect(linkRequestProgress({ ...located, step: "review" })).toMatchObject({
      next: undefined,
      previous: "access",
    });
  });
  it("skips only the choices already made by a fixed target or existing grant", () => {
    const fixed = { ...located, pickMachine: false };
    expect(linkRequestProgress({ ...fixed, step: "intro" }).next).toBe("access");
    expect(linkRequestProgress({ ...fixed, step: "access" })).toMatchObject({
      previous: "intro",
      next: "review",
      count: 2,
    });
    expect(linkRequestProgress({ ...fixed, step: "intro", asksAddress: true }).next).toBe(
      "machine",
    );
    expect(
      linkRequestProgress({ ...fixed, step: "intro", useExisting: true, asksAddress: true }),
    ).toMatchObject({ next: "review", count: 1 });
    expect(linkRequestProgress({ ...located, step: "machine", useExisting: true })).toMatchObject({
      next: "review",
      count: 2,
    });
    expect(linkRequestProgress({ ...located, step: "review", useExisting: true }).previous).toBe(
      "machine",
    );
  });
  it("returns to the missing input if a connection changes at review time", () => {
    const noCode = { ...located, ready: false };
    expect(linkRequestProgress({ ...noCode, step: "access" }).next).toBeUndefined();
    expect(linkRequestProgress({ ...noCode, step: "review" })).toMatchObject({
      current: "access",
      next: undefined,
    });
    expect(
      linkRequestProgress({ ...noCode, step: "review", machineReady: false, asksAddress: true }),
    ).toMatchObject({ current: "machine", next: undefined });
  });
});
