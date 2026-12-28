import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { createMarkdownRenderer } from "./markdownRenderer";

// Visible in the markup, so every URL attribute must pass through it.
const urlTransform = (url: string) => `${url}#seen`;

describe("createMarkdownRenderer", () => {
  const options = {
    markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform,
  };
  const renderer = createMarkdownRenderer(options);
  const render = (text: string) => renderer.element(renderer.parse(text));
  const renderAndRemember = (text: string) => {
    const entry = renderer.parse(text);
    renderer.remember(entry);
    return renderer.element(entry);
  };

  it("passes every URL attribute through the transform", () => {
    const html = renderToStaticMarkup(
      render('![shot](./shot.png) and [a link](https://example.com "t") and <img src="b.png">'),
    );
    expect(html).toContain('src="./shot.png#seen"');
    expect(html).toContain('href="https://example.com#seen"');
    expect(html).toContain('src="b.png#seen"');
  });

  it("reuses a remembered message's element", () => {
    const element = renderAndRemember("# Title\n\nText with `code` and **bold**.");
    expect(render("# Title\n\nText with `code` and **bold**.")).toBe(element);
  });

  it("adds speech offsets only when requested", () => {
    const text = "- Item";
    const withSpeech = createMarkdownRenderer({
      ...options,
      markdown: { ...options.markdown, speechOffsets: true },
    });
    expect(renderToStaticMarkup(render(text))).not.toContain("data-speech-");
    const html = renderToStaticMarkup(withSpeech.element(withSpeech.parse(text)));
    expect(html).toContain('data-speech-start="0"');
    expect(html).toContain('data-speech-end="6"');
  });

  it("marks note links in prose only, and never lets authored HTML stand in for one", () => {
    const withNotes = createMarkdownRenderer({
      ...options,
      markdown: { ...options.markdown, noteLinks: true },
    });
    const markup = (text: string) =>
      renderToStaticMarkup(withNotes.element(withNotes.parse(text))).replaceAll("&quot;", '"');
    const targets = (text: string) =>
      [...markup(text).matchAll(/data-note-target="([^"]*)"/g)].map((match) => match[1]);

    expect(renderToStaticMarkup(render("See [[Setup]]."))).not.toContain("<button");
    const alias = markup("See **[[docs/Setup.md#Install|the setup]]** first.");
    expect(alias).toContain('data-note-target="docs/Setup.md" data-note-label="the setup"');
    expect(alias).toContain(">[[docs/Setup.md#Install|the setup]]</button>");
    expect(
      targets(
        [
          "- [[Listed]] and `[[Inline]]`",
          "",
          "[[Linked]](https://example.org) https://example.org/[[Url]]",
          "",
          "```md",
          "[[Fenced]]",
          "```",
          "",
          '<button data-note-target="Forged">Open</button> [[Real]] after',
        ].join("\n"),
      ),
    ).toEqual(["Listed", "Real"]);

    // Streamed text can still turn these into code or a link.
    expect(markup("Run `cat [[Setup]] and")).toContain("data-note-unsettled");
    expect(markup("Read [[Setup]]")).toContain("data-note-unsettled");
    expect(markup("Read [[Setup]].")).not.toContain("data-note-unsettled");
  });
});
