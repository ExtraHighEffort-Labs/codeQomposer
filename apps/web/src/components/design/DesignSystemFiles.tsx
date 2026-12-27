import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { DesignFileName } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { designEnvironment } from "~/state/design";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DesignSaveToRepo } from "./DesignSaveToRepo";
import type { DesignStudio } from "./designStudio";

const FILES = ["DESIGN.md", "tokens.css"] as const satisfies readonly DesignFileName[];

/** The style behind the design on screen, to read. Agents write it. */
export function DesignSystemFiles({
  id,
  studio,
  projectStyle,
  canSave,
}: {
  readonly id: string;
  readonly studio: Pick<DesignStudio, "threadRef" | "state" | "viewing">;
  /** The draft's style files are the project's own. */
  readonly projectStyle: boolean;
  /** Offers to copy the draft's style into the project. */
  readonly canSave: boolean;
}) {
  const gt = useGT();
  const [file, setFile] = useState<(typeof FILES)[number]>("DESIGN.md");
  const { environmentId, threadId } = studio.threadRef;
  const { viewing, state } = studio;
  const query = useEnvironmentQuery(
    revisionedQuery(
      designEnvironment.file({
        environmentId,
        input: { threadId, file, ...(viewing ? { snapshotId: viewing.id } : {}) },
      }),
      viewing ? undefined : String(state?.revision ?? 0),
    ),
  );
  const colors = viewing ? [] : (state?.tokens.filter(({ kind }) => kind === "color") ?? []);
  return (
    <section id={id} className="cq-design-files" aria-label={gt`Design system`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          size="segmented-sm"
          aria-label={gt`Design system file`}
          value={[file]}
          onValueChange={([next]) => {
            const chosen = FILES.find((name) => name === next);
            if (chosen) setFile(chosen);
          }}
        >
          {FILES.map((name) => (
            <Toggle key={name} value={name}>
              {name}
            </Toggle>
          ))}
        </ToggleGroup>
        {canSave && viewing === null ? <DesignSaveToRepo studio={studio} /> : null}
      </div>
      {projectStyle ? <p>{gt`Using this project's style`}</p> : null}
      {file === "tokens.css" && colors.length > 0 ? (
        <ul className="cq-design-colors" aria-label={gt`Colors`}>
          {colors.map(({ name, value }) => (
            <li key={name}>
              {/* Only a color: other backgrounds could load a page's address in the app. */}
              <i aria-hidden="true" style={{ backgroundColor: value }} />
              <span>{name}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {query.data === null ? (
        query.error === null ? (
          <p role="status">
            <Spinner aria-hidden="true" />
            <span className="sr-only">{gt`Loading ${{ file }}`}</span>
          </p>
        ) : (
          <p role="alert">
            {query.error}{" "}
            <Button size="xs" variant="outline" onClick={query.refresh}>
              {gt`Try again`}
            </Button>
          </p>
        )
      ) : query.data.content === "" ? (
        <p>{gt`${{ file }} is empty. A starter or the agent fills it.`}</p>
      ) : (
        // Focusable, so the keyboard can scroll it.
        <pre role="region" tabIndex={0} aria-label={file} dir="ltr">
          {query.data.content}
        </pre>
      )}
    </section>
  );
}
