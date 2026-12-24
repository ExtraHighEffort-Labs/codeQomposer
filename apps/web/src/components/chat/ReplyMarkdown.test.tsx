import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { ReplyMarkdown } from "./ReplyMarkdown";

it("shows a reply without links, loading images or live HTML", () => {
  const html = renderToStaticMarkup(
    <ReplyMarkdown
      text={
        "See [the **docs**](https://example.com) and `code`.\n\n![track](https://example.com/a.png)\n\n<img src=https://example.com/b.png> <script>x</script>"
      }
    />,
  );
  expect(html).toContain("See the <strong>docs</strong> and ");
  expect(html).toMatch(/<code[^>]*>code<\/code>/);
  expect(html).not.toMatch(/<(?:a|img|script)\b/);
});
