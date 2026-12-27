import type { DesignToken } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import type { DesignDraftStep } from "./designDraft.logic";

const MAX_SWATCHES = 8;

/** The canvas while a turn designs and has not drawn a page yet. */
export function DesignDrafting({
  now,
  readProject,
  hasStyle,
  projectStyle,
  tokens,
}: {
  /** The step running this moment; null while the agent thinks. */
  readonly now: DesignDraftStep | null;
  readonly readProject: boolean;
  readonly hasStyle: boolean;
  /** That style is the project's own. */
  readonly projectStyle: boolean;
  readonly tokens: readonly DesignToken[];
}) {
  const gt = useGT();
  const steps = [
    ...(readProject
      ? [
          {
            id: "project",
            done: now !== "project",
            label: now === "project" ? gt`Reading the project` : gt`Read the project`,
          },
        ]
      : []),
    {
      id: "style",
      done: hasStyle && now !== "style",
      label:
        now === "style"
          ? gt`Writing the style`
          : projectStyle
            ? gt`Using this project's style`
            : hasStyle
              ? gt`Style saved`
              : gt`Colors, fonts and sizes`,
    },
    {
      id: "page",
      done: false,
      label: now === "page" ? gt`Writing the first section` : gt`First section of the page`,
    },
  ];
  const current = steps.find(({ id }) => id === now);
  const colors = [
    ...new Set(
      // A color made from another variable has no value outside the page.
      tokens
        .filter(({ kind, value }) => kind === "color" && !value.includes("var("))
        .map(({ value }) => value),
    ),
  ].slice(0, MAX_SWATCHES);
  return (
    <div className="cq-design-drafting">
      <div className="cq-design-drafting-sheet">
        <p className="sr-only" role="status">
          {current?.label ?? gt`Working on the design`}
        </p>
        <h3>{gt`Your page starts here`}</h3>
        <p>{gt`It shows up section by section as the agent writes it.`}</p>
        <ul>
          {steps.map(({ id, done, label }) => (
            <li key={id} data-step={done ? "done" : id === now ? "now" : "next"}>
              <i aria-hidden="true">{done ? <CheckIcon /> : null}</i>
              <span>{label}</span>
              {done || id === now ? null : <span className="sr-only">{gt`Not started yet`}</span>}
            </li>
          ))}
        </ul>
        {colors.length > 0 ? (
          <div
            className="cq-design-drafting-colors"
            role="img"
            aria-label={gt`Colors of the style`}
          >
            {colors.map((value) => (
              <i key={value} style={{ backgroundColor: value }} />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
