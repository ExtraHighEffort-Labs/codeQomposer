// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node runs the TypeScript sources directly, before the server runtime exists.
import * as NodeFS from "node:fs";

declare const __T3CODE_OPEN_DESIGN__: Record<string, string> | undefined;

// Installed builds have no source tree. vp pack embeds every inventory file marked `embed`.
const bundled = typeof __T3CODE_OPEN_DESIGN__ === "undefined" ? undefined : __T3CODE_OPEN_DESIGN__;

const MODIFICATION_NOTICE = /(?:<!--|\/\*) Modified by codeQomposer [^\n]*\n/u;

type OpenDesignPath =
  | `${"craft" | "design-systems" | "design-templates"}/${string}.${"md" | "css" | "html"}`
  | `plugins/_official/scenarios/${string}.md`;

/**
 * Text of one vendored file, without its licence change notice. Pass only paths fixed in our code.
 * Import this module dynamically: a build holds about 150 KB of text in its chunk.
 */
export function openDesignText(path: OpenDesignPath): string {
  const text = bundled
    ? bundled[path]
    : NodeFS.readFileSync(
        new URL(`../../../../third_party/open-design/${path}`, import.meta.url),
        "utf8",
      );
  if (text === undefined) throw new Error(`Missing bundled Open Design file: ${path}`);
  return text.replace(MODIFICATION_NOTICE, "");
}
