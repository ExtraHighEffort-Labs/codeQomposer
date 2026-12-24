import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import { useGT, T } from "gt-react";
import { FileDiffIcon, PencilIcon, SaveIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { FileSurfaceNotice } from "./fileSurfaceChrome";
import type { useFileSaveSession } from "./fileSaveSessions";

type Session = ReturnType<typeof useFileSaveSession>;

export function FileEditControls({
  session,
  editing,
  reviewing,
  writable,
  onEdit,
  onReview,
  onDone,
}: {
  session: Session;
  editing: boolean;
  reviewing: boolean;
  writable: boolean;
  onEdit: () => void;
  onReview: () => void;
  onDone: () => void;
}) {
  const gt = useGT();
  const { draft } = session;
  const [discarding, setDiscarding] = useState<Session["draft"]>();
  const saving = draft?.status === "saving";
  return (
    <>
      <div data-file-actions>
        {draft && discarding === draft ? (
          <>
            <span>
              <T>Discard unsaved changes?</T>
            </span>
            <Button size="xs" variant="ghost" onClick={() => setDiscarding(undefined)}>
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              variant="destructive"
              onClick={() => {
                session.discard();
                onDone();
              }}
            >
              <T>Discard changes</T>
            </Button>
          </>
        ) : (
          <>
            <span role="status">
              {draft
                ? saving
                  ? gt`Saving…`
                  : gt`Unsaved changes`
                : editing
                  ? gt`Editing`
                  : gt`Viewing`}
            </span>
            {draft && (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={saving}
                  aria-label={gt`Discard unsaved changes`}
                  onClick={() => setDiscarding(draft)}
                >
                  <Undo2Icon />
                  <span>
                    <T>Discard</T>
                  </span>
                </Button>
                {!reviewing && (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Review changes`}
                    onClick={onReview}
                  >
                    <FileDiffIcon />
                    <T>Review</T>
                  </Button>
                )}
              </>
            )}
            {reviewing || (!editing && writable) ? (
              <Button size="xs" variant="outline" onClick={onEdit}>
                <PencilIcon />
                {writable ? gt`Edit` : gt`View source`}
              </Button>
            ) : !draft && editing ? (
              <Button size="xs" variant="ghost" onClick={onDone}>
                <T>Done</T>
              </Button>
            ) : null}
            {draft && (
              <Button
                size="xs"
                disabled={!writable || saving}
                aria-keyshortcuts="Control+S Meta+S"
                onClick={session.save}
              >
                <SaveIcon />
                <T>Save</T>
              </Button>
            )}
          </>
        )}
      </div>
      {draft?.status === "conflict" ? (
        <FileSurfaceNotice>
          <T>
            File changed on disk. Your edits are still here. Copy them before discarding to reload
            the file.
          </T>
        </FileSurfaceNotice>
      ) : draft?.status === "failed" ? (
        <FileSurfaceNotice>
          <T>
            Couldn’t confirm the save. Your edits are still here. Save again to check the file and
            retry.
          </T>
        </FileSurfaceNotice>
      ) : draft?.status === "readonly" && writable ? (
        <FileSurfaceNotice>
          <T>Access changed during save. Review your edits and save again.</T>
        </FileSurfaceNotice>
      ) : null}
    </>
  );
}

export function FileChangeReview({
  name,
  draft,
  resolvedTheme,
}: {
  name: string;
  draft: NonNullable<Session["draft"]>;
  resolvedTheme: "light" | "dark";
}) {
  const gt = useGT();
  const diff = parseDiffFromFile(
    { name, contents: draft.original },
    { name, contents: draft.contents },
  );
  return (
    <DiffWorkerPoolProvider>
      <div className="flex min-h-0 flex-1 flex-col" role="region" aria-label={gt`Review changes`}>
        <div className="flex items-center gap-3 border-b px-3 py-2 text-xs">
          <strong className="flex-1">
            <T>Changes from original</T>
          </strong>
          <span className="font-mono text-primary">
            +{diff.hunks.reduce((total, hunk) => total + hunk.additionLines, 0)}
          </span>
          <span className="font-mono text-destructive">
            −{diff.hunks.reduce((total, hunk) => total + hunk.deletionLines, 0)}
          </span>
        </div>
        <Virtualizer className="min-h-0 flex-1 overflow-auto">
          <FileDiff
            fileDiff={diff}
            options={{
              disableFileHeader: true,
              diffStyle: "unified",
              overflow: "wrap",
              theme: resolveDiffThemeName(resolvedTheme),
              themeType: resolvedTheme,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
            }}
          />
        </Virtualizer>
      </div>
    </DiffWorkerPoolProvider>
  );
}
