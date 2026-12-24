import { createMarkdownRenderer } from "./markdownRenderer";

// Another run's reply is shown for reading: links keep only their text, and images never load.
const renderer = createMarkdownRenderer({
  markdown: { math: false, breaks: false, escapeHtml: true, insights: false, extensions: {} },
  components: { a: ({ children }) => <>{children}</>, img: () => null },
  urlTransform: () => "",
});

export function ReplyMarkdown({ text }: { readonly text: string }) {
  return renderer.element(renderer.parse(text));
}
