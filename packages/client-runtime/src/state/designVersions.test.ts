import type { DesignSnapshot } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { archivedVersions, inlineVersions, searchVersions } from "./designVersions.ts";

const versions = Array.from({ length: 12 }, (_, index): DesignSnapshot => ({
  id: `d${index + 1}`,
  number: index + 1,
  ...(index === 4 ? { name: "Warm checkout" } : {}),
  createdAt: "2026-12-29T12:00:00.000Z",
  createdBy: "agent",
  runId: null,
  appearance: "light",
  previewVersionId: null,
}));
const inBuild = (id: string) => id === "d4";
const numbers = (snapshots: readonly DesignSnapshot[]) => snapshots.map(({ number }) => number);

it("never archives the latest version or one in a build, and keeps the one on screen inline", () => {
  const archived = archivedVersions(versions, ["d2", "d4", "d11", "d12", "deleted"], inBuild);
  expect([...archived]).toEqual(["d2", "d11"]);
  expect(numbers(inlineVersions(versions, null, archived, inBuild))).toEqual([12, 10, 9, 4]);
  expect(numbers(inlineVersions(versions, "d2", archived, inBuild))).toEqual([12, 10, 9, 4, 2]);
  expect(numbers(inlineVersions(versions, null, new Set(), inBuild))).toEqual([12, 11, 10, 4]);
});

it("finds versions by number, name and detail", () => {
  const search = (query: string) =>
    numbers(searchVersions(versions, query, ({ name }) => `${name ?? ""} Saved Dec 29`));
  expect(search(" ")).toEqual(numbers(versions.toReversed()));
  expect(search("D1")).toEqual([1, 12, 11, 10]);
  expect(search("checkout WARM")).toEqual([5]);
  expect(search("dec")).toHaveLength(12);
  expect(search("missing")).toEqual([]);
});
