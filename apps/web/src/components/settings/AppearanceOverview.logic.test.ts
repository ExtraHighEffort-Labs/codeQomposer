import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  APPEARANCE_PRESETS,
  appearancePreset,
  densityPreviewRows,
} from "./AppearanceOverview.logic";

function shell(
  id: string,
  updatedAt: string,
  overrides: { title?: string; pinnedAt?: string; archivedAt?: string; deletedAt?: string } = {},
) {
  return {
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(id),
    title: overrides.title ?? `Thread ${id}`,
    pinnedAt: overrides.pinnedAt ?? null,
    updatedAt,
    archivedAt: overrides.archivedAt ?? null,
    deletedAt: overrides.deletedAt ?? null,
  };
}

describe("densityPreviewRows", () => {
  it("lists pinned conversations first, then the most recently updated, up to the limit", () => {
    const rows = densityPreviewRows(
      [
        shell("old", "2026-12-01T08:00:00.000Z"),
        shell("new", "2026-12-17T08:00:00.000Z"),
        shell("pinned", "2026-11-01T08:00:00.000Z", { pinnedAt: "2026-11-02T08:00:00.000Z" }),
        shell("middle", "2026-12-10T08:00:00.000Z"),
      ],
      3,
    );

    expect(rows.map((row) => [row.title, row.pinned])).toEqual([
      ["Thread pinned", true],
      ["Thread new", false],
      ["Thread middle", false],
    ]);
  });

  it("leaves out archived, deleted and untitled conversations", () => {
    const rows = densityPreviewRows(
      [
        shell("archived", "2026-12-17T08:00:00.000Z", { archivedAt: "2026-12-17T09:00:00.000Z" }),
        shell("deleted", "2026-12-17T08:00:00.000Z", { deletedAt: "2026-12-17T09:00:00.000Z" }),
        shell("untitled", "2026-12-17T08:00:00.000Z", { title: "   " }),
        shell("kept", "2026-12-01T08:00:00.000Z", { title: "  Spring menu  " }),
      ],
      3,
    );

    expect(rows).toEqual([
      {
        key: "local:kept",
        title: "Spring menu",
        pinned: false,
        updatedAt: "2026-12-01T08:00:00.000Z",
      },
    ]);
  });
});

it("recognizes saved presets without treating a custom or legacy size as automatic", () => {
  for (const [name, patch] of Object.entries(APPEARANCE_PRESETS)) {
    expect(appearancePreset(patch)).toBe(name);
  }
  expect(
    appearancePreset({ ...APPEARANCE_PRESETS.compact, fontSizeInterfaceChosen: true }),
  ).toBeNull();
  expect(appearancePreset({ ...APPEARANCE_PRESETS.balanced, fontSizeInterface: 15 })).toBeNull();
});
