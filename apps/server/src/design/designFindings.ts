import { DesignElementId, type DesignFinding } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { lintArtifact } from "../../../../third_party/open-design/apps/daemon/src/lint-artifact.ts";

const SEVERITY = { P0: "error", P1: "warning", P2: "info" } as const;
const ID_MARK = 'data-od-id="';
const isDesignElementId = Schema.is(DesignElementId);

/** The last element that starts before the excerpt ends. Styles come before every element. */
const elementAt = (html: string, snippet: string | undefined) => {
  const at = snippet ? html.indexOf(snippet) : -1;
  const mark = at === -1 ? -1 : html.lastIndexOf(ID_MARK, at + snippet!.length);
  if (mark === -1) return undefined;
  const start = mark + ID_MARK.length;
  const id = html.slice(start, html.indexOf('"', start));
  return isDesignElementId(id) ? id : undefined;
};

export const lintDesign = (html: string, tokensCss: string): ReadonlyArray<DesignFinding> =>
  // Tokens go last: one rule reads only the page's first style block.
  lintArtifact(html && `${html}\n<style>${tokensCss}</style>`).map((finding) => {
    const designId = elementAt(html, finding.snippet);
    return {
      rule: finding.id,
      severity: SEVERITY[finding.severity],
      message: `${finding.message} ${finding.fix}`,
      ...(designId === undefined ? {} : { designId }),
    };
  });
