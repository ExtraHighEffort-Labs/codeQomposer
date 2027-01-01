import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { hasAutoMemory } from "@t3tools/client-runtime/state/role-cards";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { swarmKnowledgeDraft } from "@t3tools/client-runtime/state/swarm-knowledge";
import {
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type KnowledgeDocument,
  type KnowledgePolicy,
  ROLE_MEMORY_LIMIT,
  type TicketState,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BookPlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { knowledgeEnvironment } from "~/state/knowledge";
import { useAtomCommand } from "~/state/use-atom-command";
import { isVerified } from "../tickets/TicketsPanel.logic";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { knowledgeSaveToastId } from "./KnowledgeSaveNotices";
import { type KnowledgeTarget, useKnowledgePanel } from "./useKnowledgePanel";

interface EditorProps extends KnowledgeTarget {
  readonly original?: KnowledgeDocument;
  /** The role this memory belongs to was archived while it was being edited. */
  readonly readOnly?: boolean;
  readonly initialTitle?: string;
  readonly initialBody?: string;
  readonly initialLinks?: string;
  /** The spec a prefilled draft came from. */
  readonly specVersion?: number;
  readonly policy: KnowledgePolicy;
  readonly destination: string;
  readonly captureScopeKey: string | undefined;
  readonly initialCaptureScopeKey?: string;
  readonly onClose: () => void;
}

export function KnowledgeEditor({
  threadRef,
  projectId,
  original,
  readOnly = false,
  initialTitle,
  initialBody,
  initialLinks,
  specVersion,
  policy,
  destination,
  captureScopeKey,
  initialCaptureScopeKey,
  onClose,
}: EditorProps) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(knowledgeEnvironment.write.permissionAtom(environmentId));
  const write = useAtomCommand(knowledgeEnvironment.write, { reportFailure: false });
  const [title, setTitle] = useState(original?.note.title ?? initialTitle ?? "");
  const [body, setBody] = useState(original?.content ?? initialBody ?? "");
  const [gotchas, setGotchas] = useState("");
  const [links, setLinks] = useState(initialLinks ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedScope, setConfirmedScope] = useState(initialCaptureScopeKey ?? captureScopeKey);
  const changed = !original && confirmedScope !== captureScopeKey;
  const memory = original?.note.roleMemory !== undefined;
  const tooLong = memory && body.length > ROLE_MEMORY_LIMIT;
  const review = policy === "strict" || (original && !memory && policy === "balanced");
  const valid =
    allowed &&
    !readOnly &&
    !busy &&
    title.trim() &&
    body.trim() &&
    body !== original?.content &&
    !tooLong &&
    (original || (confirmedScope && !changed));
  async function save() {
    if (!valid) return;
    const content = original
      ? body
      : [
          "# " + title.trim(),
          body.trim(),
          gotchas.trim() && "## " + gt`Gotchas` + "\n\n" + gotchas.trim(),
          links.trim(),
        ]
          .filter(Boolean)
          .join("\n\n") + "\n";
    setBusy(true);
    setError(null);
    const result = await write({
      environmentId,
      input: {
        projectId,
        threadId,
        title: title.trim(),
        content,
        ...(original
          ? { noteId: original.note.id, revision: original.revision }
          : { captureScopeKey: confirmedScope! }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`The note could not be saved.`,
      );
      return;
    }
    toastManager.add({
      id: knowledgeSaveToastId(environmentId, projectId, result.value.noteId),
      type: "success",
      title: result.value.status === "pending" ? gt`Note ready for review` : gt`Saved to Knowledge`,
    });
    onClose();
  }

  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-2.5 rounded-lg border bg-background p-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      aria-busy={busy}
    >
      <div>
        <h3 className="font-medium text-sm">{original ? gt`Edit note` : gt`Save to Knowledge`}</h3>
        <p className="mt-0.5 font-mono text-muted-foreground wrap-anywhere" dir="ltr">
          {destination}
        </p>
        {specVersion !== undefined && (
          <p className="mt-1.5 text-muted-foreground">
            {gt`Drafted from Spec v${{ version: specVersion }} and verified results. Edit it before you save.`}
          </p>
        )}
      </div>
      {readOnly && (
        <p role="status">{gt`This role is archived, so its memory is read-only. Restore the role to save this.`}</p>
      )}
      {!original && !captureScopeKey && (
        <p role="status">{gt`No writable destination is available. Your draft is still here.`}</p>
      )}
      {changed && captureScopeKey && (
        <div className="grid justify-items-start gap-1.5">
          <p role="alert">{gt`The vault or folder changed. Check the destination before saving.`}</p>
          <Button
            type="button"
            size="compact"
            variant="outline"
            disabled={busy || !allowed}
            onClick={() => {
              setConfirmedScope(captureScopeKey);
              setError(null);
            }}
          >{gt`Use this destination`}</Button>
        </div>
      )}
      {!original && (
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-title"}>{gt`Note title`}</Label>
          <Input
            id={id + "-title"}
            size="sm"
            required
            maxLength={255}
            value={title}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={id + "-body"}>{original ? gt`Markdown` : gt`Decision and rationale`}</Label>
        <Textarea
          id={id + "-body"}
          size="sm"
          rows={original || initialBody ? 10 : 3}
          value={body}
          required
          disabled={busy}
          readOnly={readOnly}
          maxLength={256000}
          aria-invalid={tooLong || undefined}
          aria-describedby={original ? id + "-hint" : undefined}
          placeholder={gt`What should the next person know, and why?`}
          onChange={(event) => setBody(event.target.value)}
        />
        {original && (
          <div id={id + "-hint"} className="grid gap-1 text-muted-foreground">
            {memory && (
              <p className={tooLong ? "text-destructive-foreground tabular-nums" : "tabular-nums"}>
                {gt`${{ count: body.length }} of ${{ limit: ROLE_MEMORY_LIMIT }} characters`}
                {tooLong && <span role="alert"> · {gt`Shorten it to save.`}</span>}
              </p>
            )}
            {!memory ? (
              <p>{gt`Keep existing frontmatter and wiki links intact.`}</p>
            ) : hasAutoMemory(body) ? (
              <p>{gt`Automatic updates only change the text between the two cq:auto-memory lines. Keep those lines.`}</p>
            ) : null}
          </div>
        )}
      </div>
      {!original && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={id + "-gotchas"}>{gt`Gotchas (optional)`}</Label>
            <Textarea
              id={id + "-gotchas"}
              size="sm"
              rows={2}
              value={gotchas}
              disabled={busy}
              onChange={(event) => setGotchas(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={id + "-links"}>{gt`Related notes (optional)`}</Label>
            <Input
              id={id + "-links"}
              size="sm"
              value={links}
              placeholder={gt`[[Architecture]] [[Rules]]`}
              disabled={busy}
              onChange={(event) => setLinks(event.target.value)}
            />
          </div>
        </>
      )}
      {error && !changed && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          type="button"
          size="compact"
          variant="ghost"
          disabled={busy}
          onClick={onClose}
        >{gt`Cancel`}</Button>
        <Button size="compact" type="submit" disabled={!valid}>
          {busy ? gt`Saving…` : review ? gt`Submit for review` : gt`Save note`}
        </Button>
      </div>
    </form>
  );
}

type CompletionProps = KnowledgeTarget & {
  readonly source: "settled" | "merged" | "tickets";
  readonly title?: string;
  /** A Swarm's board, which starts the note as an editable draft of its decisions. */
  readonly board?: TicketState | null;
};

interface Prefill {
  readonly initialTitle?: string;
  readonly initialBody?: string;
  readonly initialLinks?: string;
  readonly specVersion?: number;
}

export function SaveToKnowledge(props: CompletionProps) {
  const { threadRef, projectId, source, title, board } = props;
  const gt = useGT();
  const { state, capture, settings } = useKnowledgePanel(props);
  const allowed = useAtomValue(knowledgeEnvironment.write.permissionAtom(threadRef.environmentId));
  const [editing, setEditing] = useState<{
    key: string;
    scopeKey: string;
    prefill: Prefill;
  } | null>(null);
  const key = JSON.stringify([threadRef.environmentId, projectId, threadRef.threadId, source]);
  const open = editing?.key === key;
  if (!allowed || (!capture && !open)) return null;

  function prefill(): Prefill {
    const spec = board?.spec;
    if (!board || !spec) return {};
    const { version } = spec;
    const draft = swarmKnowledgeDraft(
      spec,
      board.tickets.filter((ticket) => isVerified(version, ticket)),
      {
        decisions: gt`Decisions and constraints`,
        acceptance: gt`Acceptance criteria`,
        results: gt`Verified results`,
      },
    );
    // An external vault cannot resolve a link into the built-in one.
    const note =
      capture?.rootId === KNOWLEDGE_INTERNAL_ROOT_ID
        ? state?.notes.find(
            (item) =>
              item.swarmThreadId === threadRef.threadId && item.swarmSpecVersion === version,
          )
        : undefined;
    const path = note?.id.slice(note.id.indexOf("/") + 1).replace(/\.md$/i, "");
    return {
      initialTitle: draft.title ? gt`${{ title: draft.title }} decisions` : gt`Swarm decisions`,
      initialBody: draft.body,
      ...(path ? { initialLinks: "[[" + path + "|Spec v" + version + "]]" } : {}),
      specVersion: version,
    };
  }

  return (
    <div>
      {capture && (
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => setEditing({ key, scopeKey: capture.scopeKey, prefill: prefill() })}
        >
          <BookPlusIcon aria-hidden="true" />
          {gt`Save to Knowledge`}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
      >
        <DialogPopup aria-label={gt`Save to Knowledge`} showCloseButton={false}>
          <DialogPanel>
            <KnowledgeEditor
              key={key}
              threadRef={threadRef}
              projectId={projectId}
              {...(open ? editing.prefill : {})}
              initialTitle={(title ?? editing?.prefill.initialTitle ?? "")
                .split(/\r?\n/, 1)[0]!
                .slice(0, 255)}
              policy={state?.policy ?? "strict"}
              destination={
                capture
                  ? capture.rootId === KNOWLEDGE_INTERNAL_ROOT_ID
                    ? gt`Project notes`
                    : [
                        settings?.knowledgeRoots?.find((root) => root.id === capture.rootId)
                          ?.name ?? gt`Linked vault`,
                        capture.folder === "." ? "" : capture.folder,
                      ]
                        .filter(Boolean)
                        .join("/")
                  : ""
              }
              captureScopeKey={capture?.scopeKey}
              {...(open ? { initialCaptureScopeKey: editing.scopeKey } : {})}
              onClose={() => setEditing(null)}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
