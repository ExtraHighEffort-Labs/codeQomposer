import type { DesignFrame, DesignPinSource, PreviewFeedbackHints } from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { FeedbackElement, FeedbackHints } from "./feedbackTypes";
import type { PreviewFrame } from "./previewFrame";

/** Stands in for the browser tab a pinned page has; a design has none. */
export const DESIGN_PIN_TAB = "design";

/** The largest side the server draws. */
const MAX_SIDE = 4_096;

export interface DesignPinView {
  readonly width: number;
  readonly height: number;
  readonly scrollX: number;
  readonly scrollY: number;
}

const side = (value: number) => Math.min(MAX_SIDE, Math.max(1, Math.round(value)));

/** What the frame shows, as the capture accepts it. Null while the frame has no size. */
export function captureView(view: DesignPinView | null): DesignPinView | null {
  if (!view || !(view.width > 0 && view.height > 0)) return null;
  return {
    width: side(view.width),
    height: side(view.height),
    scrollX: Number.isFinite(view.scrollX) ? view.scrollX : 0,
    scrollY: Number.isFinite(view.scrollY) ? view.scrollY : 0,
  };
}

type ElementKind = PreviewFeedbackHints["elements"][number]["kind"];

const KINDS: Readonly<Record<string, ElementKind>> = {
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  button: "button",
  a: "link",
  label: "label",
  input: "field",
  textarea: "field",
  select: "field",
  img: "image",
  picture: "image",
  svg: "image",
};

/** Common elements are named by kind; the rest keep the id the design itself uses for them. */
export function designHints(
  elements: DesignFrame["elements"],
  kindLabel: (kind: ElementKind) => string,
): FeedbackHints {
  return {
    elements: elements.map(({ tag, designId, rect, styles }): FeedbackElement => {
      const kind = Object.hasOwn(KINDS, tag) ? KINDS[tag] : undefined;
      const kept: Record<string, string> = {};
      for (const [key, value] of Object.entries(styles))
        if (typeof value === "string") kept[key] = value;
      return { tag, label: kind ? kindLabel(kind) : designId, rect, styles: kept, designId };
    }),
    fields: [],
  };
}

export function designPinFrame({ src, width, height }: DesignFrame["frame"]): PreviewFrame {
  return { runtimeTabId: DESIGN_PIN_TAB, url: "about:blank", title: null, src, width, height };
}

/** Stored with the pins and read by the agent, so it stays English. */
export function designPinPage({ number }: DesignPinSource): string {
  return mSource(number === null ? msg("Design draft") : msg`Design D${{ number }}`);
}
