import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { KnowledgeDecisionInput, KnowledgeReceiptInfo } from "@t3tools/contracts";
import { diffLines } from "diff";
import { useGT, useMessages } from "gt-react";
import { BookOpenIcon, CheckIcon, Undo2Icon } from "lucide-react";
import { useId, useState } from "react";

import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { openKnowledge } from "./openKnowledge";
import type { KnowledgeTarget } from "./useKnowledgePanel";

type CardProps = KnowledgeTarget & { readonly receipt: KnowledgeReceiptInfo };

function Diff({ before, after }: { readonly before: string; readonly after: string }) {
  const gt = useGT();
  const changes = diffLines(before, after, { maxEditLength: 1000 });
  if (!changes) {
    return (
      <>
        <h4>{gt`Before`}</h4>
        <pre className="whitespace-pre-wrap wrap-anywhere">{before}</pre>
        <h4>{gt`After`}</h4>
        <pre className="whitespace-pre-wrap wrap-anywhere">{after}</pre>
      </>
    );
  }
  let line = 1;
  const spans = [];
  for (const change of changes) {
    const key = line;
    line += change.count;
    const sign = change.added ? "+" : change.removed ? "−" : " ";
    spans.push(
      <span
        key={key}
        className={
          change.added
            ? "block bg-diff-addition/12"
            : change.removed
              ? "block bg-diff-deletion/12"
              : "block text-muted-foreground"
        }
      >
        {change.value.replaceAll("\r\n", "\n").replace(/^(?=[\s\S])/gm, sign + " ")}
      </span>,
    );
  }
  return (
    <pre dir="ltr" className="font-mono text-xs/5 whitespace-pre-wrap wrap-anywhere">
      {spans}
    </pre>
  );
}

function ReceiptDiff({ threadRef, projectId, receipt }: CardProps) {
  const gt = useGT();
  const { threadId, environmentId } = threadRef;
  const query = useEnvironmentQuery(
    knowledgeEnvironment.receipt({ environmentId, input: { projectId, threadId, id: receipt.id } }),
  );
  if (query.error)
    return (
      <div role="alert">
        {query.error}
        <Button size="xs" variant="outline" onClick={query.refresh}>{gt`Try again`}</Button>
      </div>
    );
  if (!query.data) return <p role="status">{gt`Loading changes…`}</p>;
  return <Diff before={query.data.before ?? ""} after={query.data.after} />;
}

function ReceiptCard(props: CardProps) {
  const { threadRef, projectId, receipt } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const diffId = useId();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = useAtomCommand(knowledgeEnvironment.decide, { reportFailure: false });
  const allowed = useAtomValue(knowledgeEnvironment.decide.permissionAtom(environmentId));
  const pending = receipt.status === "pending";
  const applied = receipt.status === "applied";
  const status = pending
    ? gt`Needs review`
    : applied
      ? gt`Saved`
      : receipt.status === "undone"
        ? gt`Undone`
        : gt`Dismissed`;

  async function act(action: KnowledgeDecisionInput["action"]) {
    if (!allowed || busy) return;
    setBusy(true);
    setError(null);
    const result = await decide({
      environmentId,
      input: { projectId, threadId, id: receipt.id, action },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The note could not be updated.`,
      );
    }
  }

  return (
    <article
      className="min-w-0 space-y-1.5 rounded-lg border border-border/75 bg-background/60 p-2.5 text-xs"
      aria-busy={busy}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          role="status"
          className={pending ? "font-medium text-you-text" : "text-muted-foreground"}
        >
          {status}
        </span>
        <strong className="min-w-0 flex-1 basis-24 font-medium wrap-anywhere" dir="auto">
          {receipt.title}
        </strong>
        <span dir="ltr" className="font-mono tabular-nums">
          <span className="text-diff-addition-foreground">+{receipt.additions}</span>{" "}
          <span className="text-diff-deletion-foreground">−{receipt.deletions}</span>
        </span>
      </div>
      <div className="font-mono text-muted-foreground wrap-anywhere" dir="ltr">
        {receipt.noteId.slice(receipt.noteId.indexOf("/") + 1)}
      </div>
      {expanded && (
        <div
          id={diffId}
          tabIndex={0}
          role="region"
          aria-label={gt`Note changes`}
          className="max-h-64 overflow-auto rounded-md border bg-muted/20 p-1.5 focus-visible:outline-ring"
        >
          <ReceiptDiff {...props} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="xs"
          variant="outline"
          aria-expanded={expanded}
          aria-controls={expanded ? diffId : undefined}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Hide diff` : gt`View diff`}
        </Button>
        {applied && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Open saved note`}
            onClick={() => openKnowledge(threadRef, receipt.noteId)}
          >
            <BookOpenIcon aria-hidden="true" />
          </Button>
        )}
        {allowed && pending && (
          <>
            <Button size="xs" disabled={busy} onClick={() => void act("approve")}>
              <CheckIcon aria-hidden="true" />
              {gt`Approve update`}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void act("dismiss")}
            >{gt`Dismiss`}</Button>
          </>
        )}
        {allowed && applied && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act("undo")}>
            <Undo2Icon aria-hidden="true" />
            {gt`Undo write`}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
    </article>
  );
}

export function KnowledgeReceiptList({
  receipts,
  ...target
}: KnowledgeTarget & { readonly receipts: readonly KnowledgeReceiptInfo[] }) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const ordered = receipts
    .filter(
      (item) => item.projectId === target.projectId && item.threadId === target.threadRef.threadId,
    )
    .sort(
      (a, b) =>
        Number(b.status === "pending") - Number(a.status === "pending") ||
        b.createdAt.localeCompare(a.createdAt),
    );
  if (!ordered.length) return null;
  return (
    <section aria-label={gt`Knowledge changes`} className="grid min-w-0 grid-cols-1 gap-1.5">
      {(all ? ordered : ordered.slice(0, 2)).map((receipt) => (
        <ReceiptCard {...target} key={receipt.id} receipt={receipt} />
      ))}
      {ordered.length > 2 && (
        <div>
          <Button variant="ghost-muted" size="xs" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? gt`Show fewer changes` : gt`Show all ${{ count: ordered.length }} changes`}
          </Button>
        </div>
      )}
    </section>
  );
}
