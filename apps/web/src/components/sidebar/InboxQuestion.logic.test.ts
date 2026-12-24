import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { describe, expect, it } from "vite-plus/test";

import {
  answerList,
  answerSummary,
  optionLabel,
  optionPicture,
  pictureFit,
  questionText,
} from "./InboxQuestion.logic";

const ask = (over: Partial<ThreadUserInputQuestion> = {}): ThreadUserInputQuestion => ({
  id: "opening",
  header: "Opening",
  question: "Which opening?",
  multiSelect: false,
  options: [
    { label: "One bouquet (Recommended)", description: "Calm" },
    { label: " All three ", description: "Quick", value: " three " },
    { label: " The shop ", description: "Warm" },
  ],
  ...over,
});

describe("questionText", () => {
  it.each([
    ["Rename user_id to account_id?", "Rename user_id to account_id?", ""],
    ["Keep `*.log` and `**/tmp`?", "Keep *.log and **/tmp?", ""],
    ["2 * 3 or $55 < ~60?", "2 * 3 or $55 < ~60?", ""],
    ["Where to?\r\n\r\n- A\n- B\n", "Where to?", "- A\n- B"],
    ["**Pick one**\nA or B", "Opening", "**Pick one**\nA or B"],
    ["See [the plan](plan.md)?", "Opening", "See [the plan](plan.md)?"],
    ["1. First\n2. Second", "Opening", "1. First\n2. Second"],
    ["Copy https://example.com/a?", "Opening", "Copy https://example.com/a?"],
    ["An `unclosed span?", "Opening", "An `unclosed span?"],
  ])("splits %j", (question, title, detail) => {
    expect(questionText({ header: "Opening", question })).toEqual({ title, detail });
  });

  it("keeps the question as the title when the agent sent no header", () => {
    expect(questionText({ header: " ", question: "**Now?**" })).toEqual({
      title: "**Now?**",
      detail: "",
    });
  });
});

it.each([
  ["Strict schemas (Recommended)", "Strict schemas", true],
  ["Strict (recommended) ", "Strict", true],
  ["(Recommended)", "(Recommended)", false],
  ["Recommended defaults", "Recommended defaults", false],
])("reads the agent's suggestion from %j", (label, text, suggested) => {
  expect(optionLabel(label)).toEqual({ text, suggested });
});

it.each([
  ["![The shop](./art/shop.png)", "WorkspaceFile", "/work/app/./art/shop.png"],
  ["![](C:\\mocks\\one.webp)", "WorkspaceFile", "C:/mocks/one.webp"],
  ['![One](https://example.com/one "Title")', "Direct", "https://example.com/one"],
  ["![Clip](./demo.mp4)", null, null],
  ["![Notes](./notes.txt)", null, null],
  ["![One](./one.png) and more", null, null],
  ["**Active** · Archived", null, null],
  [undefined, null, null],
])("finds the picture in %j", (preview, tag, target) => {
  const source = optionPicture(preview, "/work/app")?.source;
  expect(source?._tag ?? null).toBe(tag);
  expect(source ? (source._tag === "Direct" ? source.uri : source.path) : null).toBe(target);
});

it.each([
  ["a page shaped like the frame", 1440, 1000, "fill"],
  ["a long page", 800, 4000, "top"],
  ["a wide screenshot", 1600, 900, "whole"],
  ["a phone", 390, 844, "whole"],
  ["a drawing without a size", 0, 0, "whole"],
])("fits %s", (_, width, height, fit) => {
  expect(pictureFit(width, height)).toBe(fit);
});

describe("answerSummary", () => {
  const note = ask({ id: "note", options: [] });
  const questions = [ask(), note];

  it("names the choices by what the person saw and counts what they wrote and attached", () => {
    expect(
      answerSummary([ask({ multiSelect: true }), note], {
        opening: { selectedOptionValues: ["The shop", " three "] },
        note: { customAnswer: " Cream paper ", attachmentCount: 2, attachmentsBlocked: true },
      }),
    ).toEqual({ missing: null, choices: [" All three ", " The shop "], written: 1, files: 2 });
    expect(
      answerSummary(questions, {
        opening: { selectedOptionValues: ["One bouquet (Recommended)"] },
        note: { attachmentCount: 1 },
      }),
    ).toEqual({ missing: null, choices: ["One bouquet"], written: 0, files: 1 });
  });

  it.each([
    ["nothing yet", {}, 0],
    ["only blank text", { opening: { customAnswer: "  " } }, 0],
    ["the first part", { opening: { customAnswer: "None" } }, 1],
  ])("points at the part to answer with %s", (_, drafts, missing) => {
    expect(answerSummary(questions, drafts).missing).toBe(missing);
  });

  it("tells a choice from other words that read the same", () => {
    const parts = answerList("en", ["your note", "The shop"], ["your note"]);
    expect(parts.map(({ text }) => text).join("")).toBe("your note, The shop, and your note");
    expect(parts.filter(({ choice }) => choice)).toHaveLength(2);
    expect(parts.at(-1)).toEqual({ text: "your note", choice: false });
  });

  it("lets an optional part go unanswered", () => {
    expect(answerSummary([{ ...note, required: false }], {})).toEqual({
      missing: null,
      choices: [],
      written: 0,
      files: 0,
    });
  });
});
