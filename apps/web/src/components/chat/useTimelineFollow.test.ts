import { describe, expect, it } from "vite-plus/test";
import { resolveTimelineFollowVisit } from "./useTimelineFollow";

describe("resolveTimelineFollowVisit", () => {
  it("restores released follow mode on initial mount when the persisted reading position is above bottom", () => {
    const positions = new Map<string, { readonly atEnd: boolean }>([
      ["env-a:thread-1", { atEnd: false }],
      ["env-b:thread-1", { atEnd: true }],
    ]);
    const read = (key: string) => positions.get(key);

    const mountOld = resolveTimelineFollowVisit(null, "env-a:thread-1", read);
    expect(mountOld).toEqual({ threadKey: "env-a:thread-1", followEnd: false });

    // Same key keeps the exact visit instance (e.g. when activeThreadKey hydrates from null).
    expect(resolveTimelineFollowVisit(mountOld, "env-a:thread-1", read)).toBe(mountOld);

    // Switching to another environment with the same thread ID uses that environment's follow state.
    const switched = resolveTimelineFollowVisit(mountOld, "env-b:thread-1", read);
    expect(switched).toEqual({ threadKey: "env-b:thread-1", followEnd: true });

    // Unseen thread defaults to following the live end.
    expect(resolveTimelineFollowVisit(switched, "env-a:thread-fresh", read)).toEqual({
      threadKey: "env-a:thread-fresh",
      followEnd: true,
    });
  });
});
