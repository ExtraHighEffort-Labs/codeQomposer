import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vite-plus/test";

import { KnowledgeMarkdown } from "./KnowledgeMarkdown";

describe("Knowledge note preview", () => {
  it("activates only unambiguous scoped wiki links and keeps file, HTML and remote embeds inert", () => {
    const content = [
      "# Decision",
      "[[Auth/Rules.md#Policy|Read this]] or [[Setup]].",
      "[[Rules]] [[../Setup]] [[Unknown]] `[[Setup]]`",
      "[open](file:///secret) ![remote](https://example.org/beacon)",
      '<img src="https://example.org/html" onerror="alert(1)">',
      "\n```md\n[[Setup]]\n```",
    ].join("\n");
    const html = renderToStaticMarkup(
      createElement(KnowledgeMarkdown, {
        content,
        notes: [
          { id: "docs/Auth/Rules.md", title: "Login rules" },
          { id: "docs/Other/Rules.md", title: "Other rules" },
          { id: "docs/Setup.md", title: "Setup" },
        ],
        onOpen: () => {},
      }),
    );
    expect(html.match(/<button\b/g)).toHaveLength(2);
    expect(html).toContain("Read this");
    expect(html).toContain("[[Rules]]");
    expect(html).not.toMatch(/<(?:img|a|script|iframe)\b/);
    expect(html).toContain("<code>[[Setup]]</code>");
  });
});
