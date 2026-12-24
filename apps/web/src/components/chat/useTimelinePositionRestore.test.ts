import type { LegendListRef } from "@legendapp/list/react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { TimelineNavigation, TimelineViewport } from "./timelineViewport";
import {
  measuredEndOffset,
  settleListScroll,
  startTimelinePositionRestore,
} from "./useTimelinePositionRestore";

const opensAtEnd = {
  anchorLastUserMessage: false,
  onLeftEnd: () => {},
  onAnchored: () => {},
  onAligned: () => {},
};

function createTestViewport(scrollNode: { scrollTop: number }): {
  readonly viewport: TimelineViewport;
  readonly navigations: TimelineNavigation[];
  readonly emit: (navigation: TimelineNavigation) => void;
} {
  const listeners = new Set<(navigation: TimelineNavigation) => void>();
  const navigations: TimelineNavigation[] = [];
  const emit = (navigation: TimelineNavigation) => {
    for (const listener of listeners) listener(navigation);
  };
  return {
    navigations,
    emit,
    viewport: {
      scrollNode: scrollNode as unknown as HTMLElement,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      navigate: ({ releasesFollow }) => {
        const nav: TimelineNavigation = { source: "command", releasesFollow };
        navigations.push(nav);
        emit(nav);
      },
      holdProgrammaticScroll: () => () => {},
      followReleased: () => {},
      onFollowReleased: () => () => {},
    },
  };
}

describe("settleListScroll", () => {
  it("hands off when a streaming reply keeps moving the end", async () => {
    vi.useFakeTimers();
    // The node test environment has no animation frames; fake ones run on the fake clock.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    // Every correction lands, then the reply grows before the next frame.
    const element = { scrollTop: 0, scrollHeight: 5_000, clientHeight: 800 };
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      scrollToOffset: async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
        element.scrollHeight += 40;
      },
    };

    let settled = false;
    void settleListScroll(list, measuredEndOffset, () => false).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(settled).toBe(true);
  });
});

describe("startTimelinePositionRestore", () => {
  it("keeps the anchored message visible when viewport reflow shrinks the row below saved offsetWithinRow", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const element = {
      scrollTop: 0,
      scrollHeight: 4_000,
      clientHeight: 500,
      clientWidth: 1_200,
      getBoundingClientRect: () => ({ top: 0, bottom: 500, height: 500, width: 1_200 }),
    };
    const rowContentTop = 1_000;
    const rowHeight = 200;
    const rowElement = {
      getBoundingClientRect: () => ({
        top: rowContentTop - element.scrollTop,
        bottom: rowContentTop + rowHeight - element.scrollTop,
        height: rowHeight,
        width: 800,
      }),
    };
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: `msg-${index}` }));
    const scrollToOffset = vi.fn(async ({ offset }: { offset: number }) => {
      element.scrollTop = Math.max(
        0,
        Math.min(offset, element.scrollHeight - element.clientHeight),
      );
    });
    const scrollToKey = vi.fn(async ({ viewOffset = 0 }: { key: string; viewOffset?: number }) => {
      element.scrollTop = Math.max(
        0,
        Math.min(rowContentTop - viewOffset, element.scrollHeight - element.clientHeight),
      );
    });
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      getState: () => ({
        data: rows,
        indexByKey: (key: string) => rows.findIndex((row) => row.id === key),
        elementAtIndex: (index: number) => (index === 10 ? rowElement : undefined),
        sizeAtIndex: () => rowHeight,
      }),
      scrollToKey,
      scrollToIndex: vi.fn(async ({ viewOffset = 0 }: { index: number; viewOffset?: number }) => {
        element.scrollTop = Math.max(
          0,
          Math.min(rowContentTop - viewOffset, element.scrollHeight - element.clientHeight),
        );
      }),
      scrollToOffset,
      scrollToEnd: vi.fn(async () => {}),
    } as unknown as LegendListRef;
    const { viewport } = createTestViewport(element);
    let positioned: string | null = null;

    startTimelinePositionRestore({
      ...opensAtEnd,
      list,
      viewport,
      listIdentityKey: "env-1:thread-1",
      listOpenedOn: null,
      rememberedPosition: {
        rowId: "msg-10",
        offsetWithinRow: 600,
        scrollOffset: 2_600,
        atEnd: false,
      },
      citationPending: false,
      releaseForFind: false,
      onPositioned: (identity) => {
        positioned = identity;
      },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(positioned).toBe("env-1:thread-1");
    // Row spans [1000, 1200]; viewport spans [scrollTop, scrollTop + 500].
    // The anchored row must still overlap the viewport after shrinking on reflow.
    expect(rowContentTop + rowHeight).toBeGreaterThan(element.scrollTop);
    expect(rowContentTop).toBeLessThan(element.scrollTop + element.clientHeight);
  });

  it("uses key-based scrolling and waits for a transiently unmounted anchor row to mount and settle", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const element = {
      scrollTop: 0,
      scrollHeight: 6_000,
      clientHeight: 600,
      clientWidth: 900,
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600, width: 900 }),
    };
    const rows = Array.from({ length: 30 }, (_, index) => ({ id: `msg-${index}` }));
    let mountChecks = 0;
    const rowContentTop = 2_400;
    const rowHeight = 160;
    const rowElement = {
      getBoundingClientRect: () => ({
        top: rowContentTop - element.scrollTop,
        bottom: rowContentTop + rowHeight - element.scrollTop,
        height: rowHeight,
        width: 800,
      }),
    };
    const scrollToKey = vi.fn(async () => {
      // Initial estimated jump lands 180px short before containers measure.
      element.scrollTop = 2_250;
    });
    const scrollToIndex = vi.fn(async () => {
      element.scrollTop = 2_250;
    });
    const scrollToOffset = vi.fn(async ({ offset }: { offset: number }) => {
      element.scrollTop = offset;
    });
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      getState: () => ({
        data: rows,
        indexByKey: (key: string) => rows.findIndex((row) => row.id === key),
        elementAtIndex: (index: number) => {
          if (index !== 12) return undefined;
          mountChecks += 1;
          // Container mounts on the second settle frame.
          return mountChecks < 2 ? undefined : rowElement;
        },
        sizeAtIndex: () => rowHeight,
      }),
      scrollToKey,
      scrollToIndex,
      scrollToOffset,
      scrollToEnd: vi.fn(async () => {}),
    } as unknown as LegendListRef;
    const { viewport } = createTestViewport(element);
    let positioned: string | null = null;

    startTimelinePositionRestore({
      ...opensAtEnd,
      list,
      viewport,
      listIdentityKey: "env-1:thread-2",
      listOpenedOn: null,
      rememberedPosition: {
        rowId: "msg-12",
        offsetWithinRow: 30,
        scrollOffset: 2_430,
        atEnd: false,
      },
      citationPending: false,
      releaseForFind: false,
      onPositioned: (identity) => {
        positioned = identity;
      },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(positioned).toBe("env-1:thread-2");
    expect(scrollToKey).toHaveBeenCalledTimes(1);
    expect(element.scrollTop).toBe(2_430);
  });

  it("tracks dynamic size shifts during settle, handles prepends, and anchors visible content when settled", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const element = {
      scrollTop: 0,
      scrollHeight: 8_000,
      clientHeight: 600,
      clientWidth: 900,
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600, width: 900 }),
    };
    let rows = Array.from({ length: 20 }, (_, index) => ({
      id: `msg-${index}`,
      kind: "message",
      message: { id: `msg-${index}` },
    }));
    // Row shifts downward due to a history prepend and a late-loading image above it.
    let rowContentTop = 1_500;
    const rowHeight = 220;
    let settleReads = 0;
    const rowElement = {
      getBoundingClientRect: () => {
        settleReads += 1;
        if (settleReads === 2) {
          // Late image above grows by 280px after first correction.
          rowContentTop += 280;
        }
        return {
          top: rowContentTop - element.scrollTop,
          bottom: rowContentTop + rowHeight - element.scrollTop,
          height: rowHeight,
          width: 800,
        };
      },
    };
    const anchorVisibleContent = vi.fn();
    const scrollToKey = vi.fn(async () => {
      // Simulate 5 older rows prepending while scrollToKey is resolving.
      rows = [
        ...Array.from({ length: 5 }, (_, i) => ({
          id: `older-${i}`,
          kind: "message",
          message: { id: `older-${i}` },
        })),
        ...rows,
      ];
      rowContentTop += 600;
      element.scrollTop = 1_540;
    });
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      getState: () => ({
        data: rows,
        indexByKey: (key: string) => {
          const idx = rows.findIndex((row) => row.id === key);
          return idx >= 0 ? idx : undefined;
        },
        elementAtIndex: (index: number) => (rows[index]?.id === "msg-10" ? rowElement : undefined),
        sizeAtIndex: () => rowHeight,
      }),
      scrollToKey,
      scrollToIndex: vi.fn(async () => {}),
      scrollToOffset: vi.fn(async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
      }),
      scrollToEnd: vi.fn(async () => {}),
      anchorVisibleContent,
    } as unknown as LegendListRef;
    const { viewport } = createTestViewport(element);
    let positioned: string | null = null;

    startTimelinePositionRestore({
      ...opensAtEnd,
      list,
      viewport,
      listIdentityKey: "env-1:thread-dynamic",
      listOpenedOn: null,
      rememberedPosition: {
        rowId: "msg-10",
        messageId: "msg-10",
        offsetWithinRow: 40,
        viewportWidth: 900,
        scrollOffset: 1_540,
        atEnd: false,
      },
      citationPending: false,
      releaseForFind: false,
      onPositioned: (identity) => {
        positioned = identity;
      },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(positioned).toBe("env-1:thread-dynamic");
    expect(element.scrollTop).toBe(rowContentTop + 40);
    expect(anchorVisibleContent).toHaveBeenCalledWith({ key: "msg-10", hold: true });
  });

  it("yields immediately to explicit targets without scrolling to the remembered row or duplicating follow release", () => {
    const element = { scrollTop: 0 };
    const scrollToKey = vi.fn(async () => {});
    const scrollToIndex = vi.fn(async () => {});
    const scrollToOffset = vi.fn(async () => {});
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      getState: () => ({ data: [{ id: "msg-1" }] }),
      scrollToKey,
      scrollToIndex,
      scrollToOffset,
      scrollToEnd: vi.fn(async () => {}),
    } as unknown as LegendListRef;
    const { viewport, navigations } = createTestViewport(element);
    let positioned: string | null = null;

    startTimelinePositionRestore({
      ...opensAtEnd,
      list,
      viewport,
      listIdentityKey: "env-1:thread-find",
      listOpenedOn: null,
      rememberedPosition: {
        rowId: "msg-1",
        offsetWithinRow: 20,
        scrollOffset: 100,
        atEnd: false,
      },
      citationPending: false,
      explicitTargetPending: true,
      releaseForFind: true,
      onPositioned: (identity) => {
        positioned = identity;
      },
    });

    expect(positioned).toBe("env-1:thread-find");
    expect(navigations).toEqual([{ source: "command", releasesFollow: true }]);
    expect(scrollToKey).not.toHaveBeenCalled();
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("cancels in-flight restore when the user scrolls manually and does not pull them back", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const element = {
      scrollTop: 0,
      scrollHeight: 6_000,
      clientHeight: 600,
      clientWidth: 900,
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600, width: 900 }),
    };
    const rows = Array.from({ length: 20 }, (_, i) => ({ id: `msg-${i}` }));
    let resolveScroll!: () => void;
    const scrollToKey = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveScroll = resolve;
        }),
    );
    const anchorVisibleContent = vi.fn();
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      getState: () => ({
        data: rows,
        indexByKey: (key: string) => rows.findIndex((row) => row.id === key),
        elementAtIndex: () => undefined,
        sizeAtIndex: () => 120,
      }),
      scrollToKey,
      scrollToIndex: vi.fn(async () => {}),
      scrollToOffset: vi.fn(async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
      }),
      scrollToEnd: vi.fn(async () => {}),
      anchorVisibleContent,
    } as unknown as LegendListRef;
    const { viewport, emit } = createTestViewport(element);
    let positioned: string | null = null;

    startTimelinePositionRestore({
      ...opensAtEnd,
      list,
      viewport,
      listIdentityKey: "env-1:thread-cancel",
      listOpenedOn: null,
      rememberedPosition: {
        rowId: "msg-10",
        offsetWithinRow: 0,
        scrollOffset: 1_200,
        atEnd: false,
      },
      citationPending: false,
      releaseForFind: false,
      onPositioned: (identity) => {
        positioned = identity;
      },
    });

    // User manually scrolls to offset 300 before initial jump resolves.
    element.scrollTop = 300;
    emit({ source: "wheel", direction: "up" });
    resolveScroll();
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(positioned).toBe("env-1:thread-cancel");
    expect(element.scrollTop).toBe(300);
    expect(anchorVisibleContent).not.toHaveBeenCalled();
  });
});
