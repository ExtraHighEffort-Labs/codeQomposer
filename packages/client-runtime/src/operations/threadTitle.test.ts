import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { deriveThreadTitleSeed } from "./threadTitle.ts";

describe("deriveThreadTitleSeed", () => {
  const file = formatComposerContextReference({
    kind: "file",
    contextId: toComposerContextId("checkout"),
    label: "checkout.ts",
  });

  it.each([
    {
      name: "a planning request",
      text: "/draft-plan i need a website for my clay making business",
      title: "Website for my clay making business",
    },
    {
      name: "a planning request with references",
      text: `/draft-plan\nplease rework ${file} with model:codex/gpt-6.1-sol\nKeep the tests`,
      title: "Rework checkout.ts with gpt-6.1-sol",
    },
    {
      name: "a long planning request",
      text: "/draft-plan Move the nightly export job to a queue that retries failed chunks",
      title: "Move the nightly export job to a queue that…",
    },
    {
      name: "an ordinary message",
      text: "i need a website for my clay making business.\nIt sells mugs",
      title: "i need a website for my clay making business. It s...",
    },
    {
      name: "a message about the planning command",
      text: "what does /draft-plan do?",
      title: "what does /draft-plan do?",
    },
  ])("titles $name, the same when derived again", ({ text, title }) => {
    const seed = deriveThreadTitleSeed({ text, attachments: [] });
    expect(seed).toBe(title);
    // Mobile relaunches a thread from its title.
    expect(deriveThreadTitleSeed({ text: seed, attachments: [] })).toBe(seed);
  });

  it("titles a planning request without words by what it attached", () => {
    expect(
      deriveThreadTitleSeed({
        text: "/draft-plan ",
        attachments: [
          { type: "file", name: "brief.pdf", mimeType: "application/pdf", sizeBytes: 1 },
        ],
      }),
    ).toBe("File: brief.pdf");
  });
});
