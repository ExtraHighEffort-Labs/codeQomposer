import { describe, expect, it } from "vite-plus/test";

import type { LocalProfile } from "./firstLightTypes";
import {
  normalizeReleaseNotes,
  resolveDraftProjectLabel,
  resolveMaintenanceReadiness,
  summarizeLocalWork,
  toLowerRoman,
} from "./FirstLightMaintenance.logic";

const BASE_PROFILE: LocalProfile = {
  machine: "HomeStudio",
  user: "Alex",
  projects: [
    { id: "p1", name: "North Pier", chats: 9 },
    { id: "p2", name: "Glasshouse", chats: 6 },
    { id: "p3", name: "Fjord", chats: 3 },
  ],
  draftCount: 1,
  resume: {
    title: "Keep the guest count",
    branch: "fix/guest-count",
    draft: "Check the sold-out dates too.",
  },
};

describe("FirstLightMaintenance.logic", () => {
  it.each([
    {
      label: "allows ready update even when previous build is not retained or profile is flagged",
      input: {
        mode: "update" as const,
        review: { verified: true, compatible: false },
        activeRuns: 0,
        draftsSaved: true,
        busy: false,
      },
      expected: { blockers: [], activeRunCount: 0, canConfirm: true },
    },
    {
      label: "blocks unverified package on update",
      input: {
        mode: "update" as const,
        review: { verified: false, compatible: true },
        activeRuns: 0,
        draftsSaved: true,
        busy: false,
      },
      expected: { blockers: ["unverified"], activeRunCount: 0, canConfirm: false },
    },
    {
      label: "blocks active runs and unsaved drafts on update",
      input: {
        mode: "update" as const,
        review: { verified: true, compatible: true },
        activeRuns: 2,
        draftsSaved: false,
        busy: false,
      },
      expected: {
        blockers: ["active-runs", "unsaved-drafts"],
        activeRunCount: 2,
        canConfirm: false,
      },
    },
    {
      label: "blocks invalid active run counts fail-closed",
      input: {
        mode: "rollback" as const,
        review: { verified: true, compatible: true },
        activeRuns: Number.NaN,
        draftsSaved: true,
        busy: false,
      },
      expected: { blockers: ["active-runs"], activeRunCount: null, canConfirm: false },
    },
    {
      label: "blocks incompatible rollback and reports every active blocker",
      input: {
        mode: "rollback" as const,
        review: { verified: false, compatible: false },
        activeRuns: 1,
        draftsSaved: false,
        busy: false,
      },
      expected: {
        blockers: ["unverified", "active-runs", "unsaved-drafts", "incompatible"],
        activeRunCount: 1,
        canConfirm: false,
      },
    },
    {
      label: "disables confirm while busy without reporting blockers",
      input: {
        mode: "update" as const,
        review: { verified: true, compatible: true },
        activeRuns: 0,
        draftsSaved: true,
        busy: true,
      },
      expected: { blockers: [], activeRunCount: 0, canConfirm: false },
    },
  ])("resolveMaintenanceReadiness: $label", ({ input, expected }) => {
    expect(resolveMaintenanceReadiness(input)).toEqual(expected);
  });

  it("summarizes valid local work and drops corrupt counts", () => {
    expect(summarizeLocalWork(BASE_PROFILE)).toEqual({
      projects: 3,
      chats: 18,
      drafts: 1,
    });
    expect(
      summarizeLocalWork({
        ...BASE_PROFILE,
        projects: [
          { id: "p1", name: "North Pier", chats: 9 },
          { id: "p2", name: "Broken", chats: Number.NaN },
        ],
        draftCount: -1,
      }),
    ).toEqual({
      projects: 2,
      chats: null,
      drafts: null,
    });
    expect(
      summarizeLocalWork({
        ...BASE_PROFILE,
        projects: [],
        draftCount: 0,
        resume: null,
      }),
    ).toEqual({
      projects: 0,
      chats: 0,
      drafts: 0,
    });
  });

  it("attributes a single draft to the first project only when unambiguous", () => {
    expect(resolveDraftProjectLabel(BASE_PROFILE, 1)).toBe("North Pier");
    expect(
      resolveDraftProjectLabel(
        {
          ...BASE_PROFILE,
          resume: { title: "Thread", branch: null, draft: null },
        },
        1,
      ),
    ).toBeNull();
    expect(
      resolveDraftProjectLabel(
        {
          ...BASE_PROFILE,
          projects: [{ id: "p1", name: "North Pier", chats: 2 }],
          resume: null,
        },
        1,
      ),
    ).toBe("North Pier");
    expect(resolveDraftProjectLabel(BASE_PROFILE, 2)).toBeNull();
  });

  it("normalizes release notes with unique keys and lowercase roman numerals", () => {
    expect(
      normalizeReleaseNotes([
        { title: "  Faster chats ", detail: "  Loads latest first " },
        { title: "   ", detail: " " },
        { title: "Title only", detail: "" },
        { title: "Title only", detail: "" },
        { title: "", detail: "Detail only" },
      ]),
    ).toEqual([
      {
        key: "Faster chats\u0000Loads latest first#1",
        numeral: "i",
        title: "Faster chats",
        detail: "Loads latest first",
      },
      { key: "Title only\u0000#1", numeral: "ii", title: "Title only", detail: "" },
      { key: "Title only\u0000#2", numeral: "iii", title: "Title only", detail: "" },
      { key: "\u0000Detail only#1", numeral: "iv", title: "", detail: "Detail only" },
    ]);
    expect([1, 2, 4, 9, 14, 0, 4000].map(toLowerRoman)).toEqual([
      "i",
      "ii",
      "iv",
      "ix",
      "xiv",
      "0",
      "4000",
    ]);
  });
});
