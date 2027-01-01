import { useAtomValue } from "@effect/atom-react";
import type { TicketSpec } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { PencilIcon, PlayIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { create } from "zustand";

import { formatEnvironmentQueryError } from "~/state/query";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { openKnowledge } from "../knowledge/openKnowledge";
import { useKnowledgePanel } from "../knowledge/useKnowledgePanel";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { openTickets } from "./openTickets";
import { type BoardProps, type SpecDraft, liveTickets, specEdit } from "./TicketsPanel.logic";

const KnowledgeMarkdown = lazy(async () => ({
  default: (await import("../knowledge/KnowledgeMarkdown")).KnowledgeMarkdown,
}));

interface Draft extends SpecDraft {
  readonly saving?: boolean;
  readonly error?: string;
}

// Switching to a ticket or a linked note can unmount the editor.
const useDrafts = create<ReadonlyMap<string, Draft>>(() => new Map());

function draftKey({ threadRef, projectId, board }: BoardProps) {
  return JSON.stringify([threadRef.environmentId, projectId, threadRef.threadId, board.runId]);
}

function setDraft(key: string, draft: Draft | null) {
  useDrafts.setState((current) => {
    const next = new Map(current);
    if (draft) next.set(key, draft);
    else next.delete(key);
    return next;
  }, true);
}

export function useSpecDraft(props: BoardProps) {
  return useDrafts((drafts) => drafts.get(draftKey(props)));
}

export function ResumeTickets(props: BoardProps) {
  const gt = useGT();
  const { threadRef, board } = props;
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(ticketEnvironment.resume.permissionAtom(environmentId));
  const resolve = useMessages();
  const resume = useAtomCommand(ticketEnvironment.resume, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const draft = useSpecDraft(props);
  if (!board.paused || !board.spec || board.closedAt !== undefined) return null;
  const expectedVersion = board.spec.version;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs">
      <span className="min-w-0 flex-1 basis-36">
        {draft
          ? gt`Save or discard your spec draft before dispatching.`
          : gt`Dispatch paused at Spec v${expectedVersion}`}
      </span>
      {allowed && (
        <Button
          size="compact"
          disabled={busy || !!draft}
          onClick={async () => {
            setBusy(true);
            const result = await resume({ environmentId, input: { threadId, expectedVersion } });
            setBusy(false);
            if (result._tag === "Failure") {
              toastManager.add({
                type: "error",
                title: formatEnvironmentQueryError(result.cause, resolve),
              });
            }
          }}
        >
          <PlayIcon aria-hidden="true" />
          {busy ? gt`Dispatching…` : gt`Dispatch tasks`}
        </Button>
      )}
    </div>
  );
}

export function TicketSpecView(props: BoardProps & { readonly spec: TicketSpec }) {
  const gt = useGT();
  const messages = useMessages();
  const { spec, threadRef, board } = props;
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(ticketEnvironment.edit.permissionAtom(environmentId));
  const edit = useAtomCommand(ticketEnvironment.edit, { reportFailure: false });
  const { state } = useKnowledgePanel(props);
  const key = draftKey(props);
  const saved = useSpecDraft(props);
  const closed = board.closedAt !== undefined;
  const draft = closed ? undefined : saved;
  const conflict =
    draft && !draft.saving && draft.version !== spec.version && draft.content !== spec.content;
  const change = draft && specEdit(draft, spec);
  async function save() {
    if (!draft || draft.saving || !allowed || !change) return;
    setDraft(key, { ...draft, saving: true });
    const result = await edit({ environmentId, input: { threadId, ...change } });
    if (result._tag === "Failure") {
      setDraft(key, {
        ...draft,
        saving: false,
        error: formatEnvironmentQueryError(result.cause, messages),
      });
      return;
    }
    setDraft(key, null);
    toastManager.add({ type: "success", title: gt`Spec saved` });
  }
  return (
    <>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto font-semibold">{gt`Spec v${spec.version}`}</h2>
        <Button
          size="compact"
          variant="ghost-muted"
          onClick={() => openTickets(props.viewerRef ?? threadRef, "tickets")}
        >
          {gt`Tasks (${liveTickets(board.tickets).length})`}
        </Button>
        {!draft && allowed && !closed && (
          <Button
            size="compact"
            variant="outline"
            onClick={() => setDraft(key, { version: spec.version, content: spec.content })}
          >
            <PencilIcon aria-hidden="true" />
            {gt`Edit spec`}
          </Button>
        )}
      </header>
      <ResumeTickets {...props} />
      {draft ? (
        <form
          className="grid min-w-0 grid-cols-1 gap-3"
          aria-busy={draft.saving}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {conflict && (
            <div className="grid grid-cols-1 gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
              <p role="alert">{gt`Spec v${spec.version} arrived while you were editing v${draft.version}. Compare the latest text with your draft before saving.`}</p>
              <pre
                tabIndex={0}
                className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere"
              >
                {spec.content}
              </pre>
              <div>
                <Button
                  size="compact"
                  variant="outline"
                  disabled={draft.saving || !allowed}
                  onClick={() => setDraft(key, { version: spec.version, content: draft.content })}
                >
                  {gt`Use my draft for v${spec.version + 1}`}
                </Button>
              </div>
            </div>
          )}
          <Textarea
            aria-label={gt`Spec draft`}
            size="sm"
            rows={14}
            maxLength={64000}
            required
            readOnly={draft.saving || !allowed}
            value={draft.content}
            onChange={(event) =>
              setDraft(key, { version: draft.version, content: event.target.value })
            }
          />
          {draft.error && (
            <p role="alert" className="text-xs text-destructive-foreground">
              {draft.error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              size="compact"
              disabled={draft.saving}
              onClick={() => setDraft(key, null)}
            >
              {gt`Discard draft`}
            </Button>
            <Button type="submit" size="compact" disabled={draft.saving || !allowed || !change}>
              {draft.saving ? gt`Saving…` : gt`Save & reconcile`}
            </Button>
          </div>
        </form>
      ) : (
        <Suspense fallback={<p role="status">{gt`Loading spec…`}</p>}>
          <KnowledgeMarkdown
            content={spec.content}
            notes={state?.notes ?? []}
            onOpen={(id) => openKnowledge(props.viewerRef ?? threadRef, id)}
          />
        </Suspense>
      )}
    </>
  );
}
