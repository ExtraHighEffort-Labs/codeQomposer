import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_PREVIEW_FEEDBACK_HINTS,
  isSameFeedbackPage,
  PREVIEW_FEEDBACK_HINTS_SCRIPT,
  sanitizePreviewFeedbackHints,
} from "./previewFeedbackHints.ts";

interface FakeElement {
  readonly localName: string;
  readonly attributes: readonly string[];
  readonly box: readonly [left: number, top: number, right: number, bottom: number];
  readonly visible?: boolean;
  readonly parentElement?: { readonly isContentEditable: boolean };
}

// Private content the script must never read; the fake throws if it is touched.
const guarded = (element: FakeElement) =>
  Object.defineProperties(
    {
      ...element,
      matches: (selector: string) =>
        selector.split(",").some((part) => {
          const piece = part.trim();
          return (
            new RegExp(`^${element.localName}(?![\\w-])`).test(piece) ||
            element.attributes.some((name) => piece.startsWith(`[${name}`))
          );
        }),
      getBoundingClientRect: () => {
        const [left, top, right, bottom] = element.box;
        return { left, top, right, bottom };
      },
      checkVisibility: () => element.visible !== false,
    },
    Object.fromEntries(
      ["textContent", "innerText", "innerHTML", "outerHTML", "value", "getAttribute"].map(
        (name) => [
          name,
          {
            get: () => {
              throw new Error(`read ${name}`);
            },
          },
        ],
      ),
    ),
  );

const runScript = (elements: readonly FakeElement[]) =>
  NodeVM.runInNewContext(PREVIEW_FEEDBACK_HINTS_SCRIPT, {
    innerWidth: 1000,
    innerHeight: 500,
    document: { documentElement: {}, querySelectorAll: () => elements.map(guarded) },
    getComputedStyle: () => ({
      getPropertyValue: (key: string) =>
        ({ color: "rgb(1, 2, 3)", "font-size": "16px", "font-family": "Inter, sans-serif" })[key] ??
        "",
    }),
  }) as unknown;

describe("PREVIEW_FEEDBACK_HINTS_SCRIPT", () => {
  it("reads visible geometry and styles only, clipped to the viewport", () => {
    const hints = sanitizePreviewFeedbackHints(
      runScript([
        { localName: "h1", attributes: [], box: [100, -50, 600, 100] },
        { localName: "input", attributes: [], box: [0, 200, 250, 250] },
        { localName: "div", attributes: ["contenteditable"], box: [500, 300, 1200, 400] },
        // Inside the editable region above, so it is not a second field.
        {
          localName: "p",
          attributes: ["contenteditable"],
          box: [500, 300, 600, 320],
          parentElement: { isContentEditable: true },
        },
        { localName: "button", attributes: [], box: [0, 0, 100, 40], visible: false },
        { localName: "a", attributes: [], box: [0, 600, 100, 650] },
        { localName: "img", attributes: [], box: [10, 10, 11, 200] },
      ]),
    );
    const styles = {
      color: "rgb(1, 2, 3)",
      "font-size": "16px",
      "font-family": "Inter, sans-serif",
    };
    expect(hints).toEqual({
      elements: [
        { kind: "heading", tag: "h1", rect: { x: 0.1, y: 0, width: 0.5, height: 0.2 }, styles },
        { kind: "field", tag: "input", rect: { x: 0, y: 0.4, width: 0.25, height: 0.1 }, styles },
        { kind: "field", tag: "div", rect: { x: 0.5, y: 0.6, width: 0.5, height: 0.2 }, styles },
      ],
      fields: [
        { x: 0, y: 0.4, width: 0.25, height: 0.1 },
        { x: 0.5, y: 0.6, width: 0.5, height: 0.2 },
      ],
    });
  });

  it("keeps listing fields to mask after the element cap", () => {
    const inputs = Array.from({ length: 260 }, (): FakeElement => ({
      localName: "input",
      attributes: [],
      box: [0, 0, 100, 20],
    }));
    const hints = sanitizePreviewFeedbackHints(runScript(inputs));
    expect([hints.elements.length, hints.fields.length]).toEqual([200, 100]);
  });
});

describe("sanitizePreviewFeedbackHints", () => {
  const rect = [0.1, 0.2, 0.3, 0.4];
  const element = (patch: Record<string, unknown>) => ({
    elements: [{ kind: "button", tag: "button", rect, styles: {}, ...patch }],
    fields: [],
  });

  it.each([
    { name: "a non-object", raw: "<p>hi</p>", expected: EMPTY_PREVIEW_FEEDBACK_HINTS },
    { name: "missing lists", raw: { elements: [] }, expected: EMPTY_PREVIEW_FEEDBACK_HINTS },
    {
      name: "an unknown kind",
      raw: element({ kind: "script" }),
      expected: EMPTY_PREVIEW_FEEDBACK_HINTS,
    },
    {
      name: "an unknown tag",
      raw: element({ tag: "my-secret-widget" }),
      expected: { kind: "button", tag: "div" },
    },
    {
      name: "a rect past the edges",
      raw: element({ rect: [0.9, -1, 0.5, 2] }),
      expected: { rect: { x: 0.9, y: 0, width: 0.1, height: 1 } },
    },
    {
      name: "a non-finite rect",
      raw: element({ rect: [0, 0, Number.NaN, 1] }),
      expected: EMPTY_PREVIEW_FEEDBACK_HINTS,
    },
    {
      name: "unsafe or unknown style values",
      raw: element({
        styles: {
          color: "rgb(0, 0, 0)",
          "background-color": "url(https://example.test/x)",
          "font-family": "Inter, </style><script>",
          "font-size": "12.5px",
          "font-weight": "700",
          "border-radius": "4px 50%",
          "text-align": "expression(alert(1))",
          content: "secret",
        },
      }),
      expected: {
        styles: {
          color: "rgb(0, 0, 0)",
          "font-size": "12.5px",
          "font-weight": "700",
          "border-radius": "4px 50%",
        },
      },
    },
  ])("keeps only allowed data from $name", ({ raw, expected }) => {
    const hints = sanitizePreviewFeedbackHints(raw);
    if (expected === EMPTY_PREVIEW_FEEDBACK_HINTS) expect(hints).toEqual(expected);
    else expect(hints.elements).toEqual([expect.objectContaining(expected)]);
  });
});

describe("isSameFeedbackPage", () => {
  it.each([
    ["http://localhost:5173/about#team", "http://localhost:5173/about", true],
    ["http://localhost:5173/about?tab=1", "http://localhost:5173/about", false],
    ["http://localhost:5173/", "http://localhost:4173/", false],
    ["not a url", "not a url", true],
  ])("%s and %s: %s", (actual, expected, same) => {
    expect(isSameFeedbackPage(actual, expected)).toBe(same);
  });
});
