import type { DesignEditAction, DesignState } from "@t3tools/contracts";
import { useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { designEnvironment } from "~/state/design";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import type { DesignStudio } from "./designStudio";

/** Sends one design's edits in order, each on top of the revision the one before it left. */
export function useDesignEdits({ threadRef, state }: Pick<DesignStudio, "threadRef" | "state">) {
  const { environmentId, threadId } = threadRef;
  const runEdit = useOrchestrationCommand(designEnvironment.edit, { reportFailure: false });
  const own = useRef<DesignState | null>(null);
  /** The newest edit on its way. Answers whether it and the ones it waited for were saved. */
  const tail = useRef<Promise<boolean> | null>(null);
  const [pending, setPending] = useState(0);
  // An edit's answer can arrive before the state it caused.
  const revision = useStableCallback(() =>
    Math.max(state?.revision ?? 0, own.current?.revision ?? 0),
  );
  /** The revision each of this client's edits led to, by the one it changed. */
  const steps = useRef(new Map<number, number>());
  /** The newest revision that only this client's edits separate from `from`. */
  const follow = (from: number) => {
    let newest = from;
    for (let next = steps.current.get(from); next !== undefined; next = steps.current.get(next))
      newest = next;
    return newest;
  };
  /**
   * Without `expectedRevision`, applies to the newest design this client has seen. A function is
   * read once the edits before this one are saved.
   */
  const apply = (action: DesignEditAction, expectedRevision?: number | (() => number)) => {
    const before = tail.current;
    const sent = Promise.resolve(before).then(async () => {
      const expected =
        typeof expectedRevision === "function"
          ? expectedRevision()
          : (expectedRevision ?? revision());
      const result = await runEdit({
        environmentId,
        input: { threadId, expectedRevision: expected, action },
      });
      if (result._tag === "Success") {
        own.current = result.value;
        if (result.value.revision > expected) steps.current.set(expected, result.value.revision);
      }
      return result;
    });
    const saved = sent.then(async (result) => {
      const earlier = await (before ?? true);
      if (tail.current === saved) tail.current = null;
      setPending((count) => count - 1);
      return earlier && result._tag === "Success";
    });
    tail.current = saved;
    setPending((count) => count + 1);
    return sent;
  };
  /** Waits for every edit on its way. Answers false when one was not saved. */
  const settled = async () => {
    let saved = true;
    while (tail.current !== null) saved = (await tail.current) && saved;
    return saved;
  };
  return { apply, revision, follow, settled, pending: pending > 0 };
}

export type DesignEdits = ReturnType<typeof useDesignEdits>;
