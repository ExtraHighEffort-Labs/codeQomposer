import { extractInlineCodeSpans, extractMarkdownLinkHrefs } from "@t3tools/shared/markdownLinks";
import { resolveInlineCodeFileLinkMeta, resolveMarkdownFileLinkMeta } from "../../markdown-links";

export function recentFileMentions(
  messages: readonly { role: string; text: string; workflowScript?: boolean | undefined }[],
  cwd: string,
) {
  const paths = new Map<string, { path: string; line: number | undefined }>();
  for (const message of messages.slice(-40).reverse()) {
    if (message.role === "system" || message.workflowScript) continue;
    const links = [
      ...extractMarkdownLinkHrefs(message.text).map((href) =>
        resolveMarkdownFileLinkMeta(href, cwd),
      ),
      ...extractInlineCodeSpans(message.text).map((span) =>
        resolveInlineCodeFileLinkMeta(span, cwd),
      ),
    ];
    for (const link of links) {
      const path = link?.workspaceRelativePath;
      if (!path || path === "." || paths.has(path)) continue;
      paths.set(path, { path, line: link?.line });
      if (paths.size === 6) return [...paths.values()];
    }
  }
  return [...paths.values()];
}
