import type { DesignSnapshot } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { archivedVersions, searchVersions, visibleDesignVersions } from "./designVersions.ts";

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

it("never archives the latest version or one in a build, and keeps the selected version in the picker", () => {
  const archived = archivedVersions(versions, ["d2", "d4", "d11", "d12", "deleted"], inBuild);
  expect([...archived]).toEqual(["d2", "d11"]);
  const matches = versions.toReversed();
  expect(numbers(visibleDesignVersions(matches, null, archived, false))).toEqual([
    12, 10, 9, 8, 7, 6, 5, 4, 3, 1,
  ]);
  expect(numbers(visibleDesignVersions(matches, "d2", archived, false))).toEqual([
    12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
  ]);
  expect(visibleDesignVersions(matches, null, archived, true)).toEqual(matches);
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
