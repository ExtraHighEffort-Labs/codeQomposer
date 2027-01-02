import { describe, expect, it } from "vite-plus/test";

import { mobileComposerLayout } from "./mobileComposerLayout.ts";

const PHONE_CHAT = {
  phoneWidth: true,
  startedChat: true,
  answeringQuestion: false,
  comparingModels: false,
  pickerInFooter: false,
  sheetOpen: false,
};

describe("mobileComposerLayout", () => {
  it.each([
    ["a chat on a phone", {}, { sheet: true, row: true }],
    ["a wide window", { phoneWidth: false }, { sheet: false, row: false }],
    ["the start page", { startedChat: false }, { sheet: false, row: false }],
    ["several models", { comparingModels: true }, { sheet: false, row: false }],
    // The sheet must not unmount here: it can hold a half-written handoff.
    ["a question", { answeringQuestion: true }, { sheet: true, row: false }],
    [
      "a phone turned with the sheet open",
      { phoneWidth: false, sheetOpen: true },
      { sheet: true, row: true },
    ],
    [
      "a window narrowed with the footer's picker open",
      { pickerInFooter: true },
      { sheet: false, row: false },
    ],
  ])("places the controls for %s", (_name, change, layout) => {
    expect(mobileComposerLayout({ ...PHONE_CHAT, ...change })).toEqual(layout);
  });
});
