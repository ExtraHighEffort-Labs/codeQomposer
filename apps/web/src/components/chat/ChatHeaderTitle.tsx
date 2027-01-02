import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveThreadTitleRename } from "@t3tools/client-runtime/state/chat-header";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { flushSync } from "react-dom";

import { useQuietThreadShellSelector } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

/** Renames the open thread in place. `editing` is the title it started from, or null. */
export function useThreadRename({
  threadRef: { environmentId, threadId },
  enabled,
  title,
  returnFocusRef,
}: {
  readonly threadRef: ScopedThreadRef;
  /** False before the first message, when there is no thread to rename. */
  readonly enabled: boolean;
  readonly title: string;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const gt = useGT();
  const m = useMessages();
  const canRename = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<(ScopedThreadRef & { readonly title: string }) | null>(
    null,
  );
  const current =
    renaming !== null &&
    canRename &&
    renaming.threadId === threadId &&
    renaming.environmentId === environmentId;
  if (renaming !== null && !current) setRenaming(null);
  const editing = current ? renaming.title : null;
  const mayRename = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const start = () => {
    if (enabled && mayRename()) setRenaming({ environmentId, threadId, title });
  };
  const discard = () => setRenaming(null);
  const close = () => {
    flushSync(discard);
    returnFocusRef.current?.focus({ preventScroll: true });
  };
  const commit = (next: string) => {
    discard();
    if (!mayRename()) return;
    const resolution = resolveThreadTitleRename({ title: next, originalTitle: editing ?? title });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId,
      input: { threadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        });
      }
    });
  };
  return { canRename, editing, start, discard, close, commit };
}

/** Enter and leaving the field save the title; Escape and a press on a button do not. */
export function ThreadTitleInput({
  initialTitle,
  rename,
}: {
  readonly initialTitle: string;
  readonly rename: Pick<ReturnType<typeof useThreadRename>, "discard" | "close" | "commit">;
}) {
  const gt = useGT();
  const settledRef = useRef(false);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    settledRef.current = true;
    if (event.key === "Enter") rename.commit(event.currentTarget.value);
    rename.close();
  };
  return (
    <input
      autoFocus
      dir="auto"
      aria-label={gt`Thread title`}
      className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2.5 py-1 text-sm font-medium text-foreground outline-hidden selection:bg-primary/20 selection:text-foreground focus:border-ring focus:ring-1 focus:ring-inset focus:ring-ring/40"
      defaultValue={initialTitle}
      onBlur={(event) => {
        if (settledRef.current) return;
        if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("button")) {
          rename.discard();
          return;
        }
        rename.commit(event.currentTarget.value);
      }}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
    />
  );
}

const selectShellSettled = (shell: EnvironmentThreadShell | null) =>
  shell?.settledOverride === "settled";

/** What the title alone does not say: the thread is settled, or an agent elsewhere started it. */
export function ThreadTitleState({
  threadRef,
  linkOrigin,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly linkOrigin: string | null | undefined;
}) {
  const gt = useGT();
  const settled = useQuietThreadShellSelector(threadRef, selectShellSettled);
  return (
    <>
      {settled ? (
        // The settled bar already says it where the title has no room.
        <span className="ms-1.5 inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs font-medium @max-[300px]/conversation-identity:hidden">
          <CheckCircle2Icon aria-hidden className="size-3.5" />
          {gt({ context: "thread status" })`Settled`}
        </span>
      ) : null}
      {linkOrigin ? (
        <SharedTooltipTrigger
          render={<Badge variant="info" size="sm" />}
          label={
            <>
              <T>
                Started by an agent on <Var>{linkOrigin}</Var> through a linked environment.
              </T>
            </>
          }
        >
          <T>
            From <Var>{linkOrigin}</Var>
          </T>
        </SharedTooltipTrigger>
      ) : null}
    </>
  );
}
