import { describe, expect, it } from "vite-plus/test";

import { type DesignTextDraft, followPage, isOvertaken } from "./designText.logic";

const link = { designId: "a-1", tag: "a", text: "Start", href: "/start" };
const typing = (typed: Partial<Pick<DesignTextDraft, "text" | "href">>): DesignTextDraft => ({
  ...link,
  base: { text: link.text, href: link.href },
  revision: 3,
  ...typed,
});

describe("an edit in progress when the page changes", () => {
  it("keeps typed text and reports a change to that same text", () => {
    const draft = typing({ text: "Start free" });
    const page = { ...link, text: "Begin" };
    expect(followPage(draft, page)).toBe(draft);
    expect(isOvertaken(draft, page)).toBe(true);
  });

  it("follows the field the user left alone, so saving can't put the old one back", () => {
    const page = { ...link, href: "/signup" };
    const draft = typing({ text: "Start free" });
    expect(isOvertaken(draft, page)).toBe(false);
    expect(followPage(draft, page)).toMatchObject({
      text: "Start free",
      href: "/signup",
      base: { text: "Start", href: "/signup" },
    });
  });
});
