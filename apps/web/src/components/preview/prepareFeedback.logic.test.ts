import { describe, expect, it } from "vite-plus/test";

import { COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS } from "@t3tools/contracts";

import { designHints } from "./designPins.logic";
import type { FeedbackDraft, FeedbackPin } from "./feedbackTypes";
import {
  coverRect,
  feedbackRefusal,
  feedbackSizes,
  NEUTRAL_FEEDBACK_ADDRESS,
  planFeedback,
  safeElementStyles,
  safeFeedbackAddress,
} from "./prepareFeedback.logic";

const PICKED_AT = "2026-12-18T10:00:00.000Z";
const SIZE = { width: 1001, height: 501 };

function pin(id: string, overrides: Partial<FeedbackPin> = {}): FeedbackPin {
  return { id, x: 0.5, y: 0.5, note: `note ${id}`, hidden: false, element: null, ...overrides };
}

function draft(overrides: Partial<FeedbackDraft> = {}): FeedbackDraft {
  return {
    id: "draft-1",
    frame: {
      runtimeTabId: "runtime-tab",
      url: "https://user:secret@shop.example.com/orders/list?session=abc#private",
      title: "Orders",
      src: "data:image/png;base64,iVBORw0KGgo=",
      width: 1001,
      height: 501,
    },
    versionId: "version-1",
    versionNumber: 3,
    tabId: "tab-1",
    capturedAt: PICKED_AT,
    hints: { elements: [], fields: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }] },
    pins: [pin("a")],
    masks: [],
    hideSensitive: true,
    includeAddress: true,
    includeElements: true,
    ...overrides,
  };
}

function plan(value: FeedbackDraft) {
  const result = planFeedback(value, SIZE, PICKED_AT);
  if (result === "comment-too-long") throw new Error("unexpected refusal");
  return result;
}

describe("safeFeedbackAddress", () => {
  it.each([
    ["https://user:pw@example.com/a/b?token=1#frag", "https://example.com/a/b"],
    ["http://localhost:5173/dashboard/", "http://localhost:5173/dashboard/"],
    [
      "https://cdn.example.com/assets/x-Amz-Signature=abc/img.png",
      "https://cdn.example.com/assets",
    ],
    [
      "https://cdn.example.com/s/9f86d081884c7d659a2feaa0c55ad015/file",
      "https://cdn.example.com/s",
    ],
    ["https://cdn.example.com/t/eyJhbGciOiJIUzI1NiJ9abc123/x", "https://cdn.example.com/t"],
    ["https://example.com/users/jane%40mail.com/profile", "https://example.com/users"],
    ["https://example.com/page;jsessionid=XYZ", "https://example.com/"],
    ["javascript:alert(1)", NEUTRAL_FEEDBACK_ADDRESS],
    ["data:text/html,hi", NEUTRAL_FEEDBACK_ADDRESS],
    ["file:///C:/Users/me/site/index.html", NEUTRAL_FEEDBACK_ADDRESS],
    ["blob:https://example.com/uuid", NEUTRAL_FEEDBACK_ADDRESS],
    ["not a url", NEUTRAL_FEEDBACK_ADDRESS],
    [`https://example.com/${"a/".repeat(1100)}`, "https://example.com/"],
  ])("%s → %s", (input, expected) => {
    expect(safeFeedbackAddress(input)).toBe(expected);
  });
});

describe("safeElementStyles", () => {
  it("keeps whitelisted, harmless values only", () => {
    expect(
      safeElementStyles({
        Color: " rgb(20, 20, 20) ",
        "font-family": '"Inter", sans-serif',
        "background-image": "linear-gradient(red, blue)",
        "background-color": "url(https://track.example/p.png)",
        "border-radius": "8px; content: 'x'",
        padding: "x".repeat(121),
        "--secret-token": "abc",
      }),
    ).toBe('color: rgb(20, 20, 20);\nfont-family: "Inter", sans-serif;');
  });
});

describe("coverRect", () => {
  it.each([
    [
      { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
      { x: 99, y: 99, width: 302, height: 53 },
    ],
    [
      { x: 0.9, y: 0.9, width: 0.5, height: 0.5 },
      { x: 899, y: 449, width: 101, height: 51 },
    ],
    [
      { x: 0.4, y: 0.4, width: -0.2, height: -0.2 },
      { x: 199, y: 99, width: 202, height: 102 },
    ],
    [
      { x: Number.NaN, y: 0, width: 0, height: 0 },
      { x: 0, y: 0, width: 1, height: 1 },
    ],
  ])("%o covers %o", (rect, expected) => {
    expect(coverRect(rect, 1000, 500)).toEqual(expected);
  });
});

describe("feedbackRefusal", () => {
  it.each([
    ["no pins", draft({ pins: [] }), "no-pins"],
    ["blank note", draft({ pins: [pin("a"), pin("b", { note: "  " })] }), "empty-note"],
    [
      "every pin hidden",
      draft({ pins: [pin("a", { hidden: true }), pin("b", { hidden: true, note: "" })] }),
      "all-hidden",
    ],
    ["blank hidden note", draft({ pins: [pin("a"), pin("b", { hidden: true, note: "" })] }), null],
    [
      "remote image",
      draft({ frame: { ...draft().frame, src: "https://example.com/x.png" } }),
      "unsupported-image",
    ],
    ["zero size", draft({ frame: { ...draft().frame, width: 0 } }), "unsupported-image"],
    ["ready", draft(), null],
  ])("%s", (_name, value, expected) => {
    expect(feedbackRefusal(value)).toBe(expected);
  });
});

describe("feedbackSizes", () => {
  it("caps the long edge, then shrinks each attempt", () => {
    expect(feedbackSizes(4000, 1000)).toEqual([
      { width: 2000, height: 500 },
      { width: 1500, height: 375 },
      { width: 1125, height: 281 },
      { width: 844, height: 211 },
    ]);
    expect(feedbackSizes(800, 600)[0]).toEqual({ width: 800, height: 600 });
  });
});

describe("planFeedback", () => {
  it("tells the agent which area a number covers", () => {
    const area = { x: 0.1, y: 0.2, width: 0.5, height: 0.25 };
    const result = plan(draft({ pins: [pin("a", { x: 0.1, y: 0.2, area }), pin("b")] }));
    expect(result.comment).toBe(
      "#1 (100, 100 px) area [100,100 501×125 px] note a\n#2 (500, 250 px) note b",
    );
    expect(result.regions).toEqual([
      { id: "a", rect: { x: 100, y: 100, width: 501, height: 125 } },
      { id: "b", rect: { x: 500, y: 250, width: 1, height: 1 } },
    ]);
  });

  it.each([
    [
      "masks always apply",
      { hideSensitive: false, masks: [{ x: 0, y: 0, width: 1, height: 1 }] },
      1,
    ],
    ["fields stay visible when hiding is off", { hideSensitive: false }, 0],
    ["fields hidden when hiding is on", { hideSensitive: true }, 1],
  ])("%s", (_name, overrides, masks) => {
    const result = plan(draft(overrides));
    expect(result.masks).toHaveLength(masks);
  });

  it("sends every pin in order, each note once", () => {
    const element = {
      tag: "BUTTON",
      label: "Pay jane@mail.com",
      rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
      styles: { color: "red", "background-image": "url(x)" },
    };
    const result = plan(
      draft({
        pins: [
          pin("a", { note: " Make this bolder ", element }),
          pin("b", { x: 0.25, y: 0.75, element: { ...element, tag: "<img onerror>" } }),
        ],
      }),
    );
    expect(result.comment).toBe(
      "#1 (500, 250 px) <button> [100,100 300×50 px] Make this bolder\n#2 (250, 375 px) <element> [100,100 300×50 px] note b",
    );
    expect(result.regions).toEqual([
      { id: "a", rect: { x: 500, y: 250, width: 1, height: 1 } },
      { id: "b", rect: { x: 250, y: 375, width: 1, height: 1 } },
    ]);
    expect(result.elements[0]).toEqual({
      id: "a",
      rect: { x: 100, y: 100, width: 300, height: 50 },
      element: {
        pageUrl: "https://shop.example.com/orders/list",
        pageTitle: "Orders",
        tagName: "button",
        selector: null,
        htmlPreview: "",
        componentName: null,
        source: null,
        stack: [],
        styles: "color: red;",
        pickedAt: PICKED_AT,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/jane|secret|session|private|runtime-tab|version-1/);
  });

  it.each([
    { hidden: false, ids: ["a", "b", "c"] },
    { hidden: true, ids: ["a", "c"] },
  ])("sends only shown pins, numbered alike everywhere (hidden $hidden)", ({ hidden, ids }) => {
    const element = (tag: string) => ({
      tag,
      label: tag,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      styles: { color: "red" },
    });
    const result = plan(
      draft({
        pins: [
          pin("a", { element: element("h1") }),
          pin("b", { x: 0.1, y: 0.1, hidden, element: element("nav") }),
          pin("c", { x: 0.9, y: 0.9, element: element("footer") }),
        ],
      }),
    );
    const numbered = ids.map((id, index) => [String(index + 1), id]);
    expect(
      result.comment.split("\n").map((line) => [line.match(/^#(\d+)/)?.[1], line.slice(-1)]),
    ).toEqual(numbered);
    expect(result.regions.map(({ id }) => id)).toEqual(ids);
    expect(result.elements.map(({ id }) => id)).toEqual(ids);
    expect(JSON.stringify(result).includes("nav")).toBe(!hidden);
  });

  it("omits elements and address when they are switched off", () => {
    const element = { tag: "a", label: "x", rect: { x: 0, y: 0, width: 1, height: 1 }, styles: {} };
    const result = plan(
      draft({ includeAddress: false, includeElements: false, pins: [pin("a", { element })] }),
    );
    expect(result).toMatchObject({
      pageUrl: NEUTRAL_FEEDBACK_ADDRESS,
      pageTitle: null,
      elements: [],
      comment: "#1 (500, 250 px) note a",
    });
  });

  it("tells the agent which design and which data-od-id a pin is on", () => {
    const { elements } = designHints(
      [
        {
          tag: "h1",
          designId: "hero-title",
          rect: { x: 0, y: 0, width: 1, height: 1 },
          styles: {},
        },
      ],
      (kind) => kind,
    );
    const result = plan(
      draft({
        frame: { ...draft().frame, url: "about:blank", title: null },
        design: { number: 2 },
        includeAddress: false,
        pins: [pin("a", { element: elements[0]! })],
      }),
    );
    expect(result).toMatchObject({ pageUrl: NEUTRAL_FEEDBACK_ADDRESS, pageTitle: "Design D2" });
    // `design_read_pins` reads the id back from exactly this selector.
    expect(result.elements[0]?.element.selector).toBe('[data-od-id="hero-title"]');
  });

  it("refuses notes past the comment limit", () => {
    const note = "x".repeat(COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS);
    expect(planFeedback(draft({ pins: [pin("a", { note })] }), SIZE, PICKED_AT)).toBe(
      "comment-too-long",
    );
    expect(plan(draft({ pins: [pin("a"), pin("b", { note, hidden: true })] })).comment).toBe(
      "#1 (500, 250 px) note a",
    );
  });
});
