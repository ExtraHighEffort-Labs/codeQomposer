import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { stackedThreadToast, toastManager } from "../ui/toast";

type BatchThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">;
type Outcome =
  | { status: "success" | "skipped" | "interrupted" }
  | { status: "failure"; error: unknown };

export function threadActionOutcome(result: AtomCommandResult<unknown, unknown>): Outcome {
  if (result._tag === "Success") return { status: "success" };
  return isAtomCommandInterrupted(result)
    ? { status: "interrupted" }
    : { status: "failure", error: squashAtomCommandFailure(result) };
}

export function reportThreadFailure(
  thread: BatchThread,
  title: string,
  error: unknown,
  resolve: MessageResolver,
) {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const message = thrownErrorMessage(error, resolve) ?? resolve(msg("An error occurred."));
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: `${thread.title} · ${key} · ${message}`,
    }),
  );
}

export async function runThreadBatch(input: {
  threads: readonly BatchThread[];
  failureTitle: string;
  canOperate?: (thread: BatchThread) => boolean;
  serial?: boolean;
  messages?: MessageResolver;
  run: (ref: ScopedThreadRef, thread: BatchThread) => Promise<Outcome>;
}) {
  const completed: string[] = [];
  const resolve = input.messages ?? mSource;
  const apply = async (thread: BatchThread) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    try {
      if (input.canOperate && !input.canOperate(thread)) {
        reportThreadFailure(
          thread,
          input.failureTitle,
          new Error(resolve(msg("This connection cannot change threads."))),
          resolve,
        );
        return;
      }
      const outcome = await input.run(ref, thread);
      if (outcome.status === "success") completed.push(scopedThreadKey(ref));
      if (outcome.status === "failure")
        reportThreadFailure(thread, input.failureTitle, outcome.error, resolve);
      return outcome.status;
    } catch (error) {
      reportThreadFailure(thread, input.failureTitle, error, resolve);
    }
  };
  if (input.serial) {
    for (const thread of input.threads) {
      if ((await apply(thread)) === "interrupted") break;
    }
  } else {
    await Promise.all(input.threads.map(apply));
  }
  const selection = useThreadSelectionStore.getState();
  if (!completed.some((key) => selection.selectedThreadKeys.has(key))) return;
  selection.removeFromSelection(completed);
  if (!selection.hasSelection()) selection.clearSelection();
}
