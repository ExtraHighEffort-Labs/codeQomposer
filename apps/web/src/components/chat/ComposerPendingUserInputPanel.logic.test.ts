import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { expect, it } from "vite-plus/test";

import { questionSummary } from "./ComposerPendingUserInputPanel.logic";

const question: ThreadUserInputQuestion = {
  id: "rollout",
  header: "Rollout",
  question: "Which teams go first?",
  multiSelect: true,
  options: [
    { label: "Engineering", value: " team-eng ", description: "Developers" },
    { label: "Design", value: "", description: "Designers" },
    { label: "Operations", description: "Operators" },
  ],
};

it("reviews exact selected values as their display labels in selection order", () => {
  expect(
    questionSummary(question, {
      selectedOptionValues: ["", " team-eng ", "team-eng", "Operations", ""],
      attachmentCount: 2,
    }),
  ).toEqual({
    text: "Design, Engineering, Operations",
    attachmentCount: 2,
    complete: true,
    skipped: false,
  });
  expect(
    questionSummary(question, { customAnswer: "  team-eng  ", selectedOptionValues: [""] }).text,
  ).toBe("team-eng");
  expect(
    questionSummary({ ...question, initialAnswer: "" }, { customAnswer: "  team-eng  " }).text,
  ).toBe("  team-eng  ");
  expect(
    questionSummary(question, {
      customAnswer: "Use [my pin](t3-context://v1/preview-annotation/test-pin) as reference",
    }).text,
  ).toBe("Use my pin as reference");
});

it("distinguishes optional skips, pending uploads, and attachment-only answers", () => {
  const freeText = { ...question, options: [], multiSelect: false };
  expect(questionSummary(freeText, undefined)).toMatchObject({ complete: false, skipped: false });
  const optional = { ...freeText, required: false };
  expect(questionSummary(optional, undefined)).toMatchObject({ complete: true, skipped: true });
  expect(questionSummary(optional, { attachmentCount: 1, attachmentsBlocked: true })).toMatchObject(
    {
      complete: false,
      skipped: false,
    },
  );
  expect(questionSummary(optional, { attachmentCount: 1 })).toEqual({
    text: "",
    attachmentCount: 1,
    complete: true,
    skipped: false,
  });
});
