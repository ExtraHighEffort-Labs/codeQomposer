import type { ProjectReadFileResult } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type RefObject, useRef, useState } from "react";
import { create } from "zustand";

import { useStableCallback } from "~/hooks/useStableCallback";
import { announce } from "~/lib/announce";
import { toastManager } from "../ui/toast";
import type { TokenFileAccess } from "./liveTokenFiles";
import { saveToken, type TokenSaveResult, type TokenTarget } from "./liveTokens.logic";

interface TokenChange extends TokenTarget {
  readonly from: string;
  readonly to: string;
}

const UNDO_LIMIT = 50;
const NO_CHANGES: readonly TokenChange[] = [];

/** Kept outside the panel, so closing it or showing another tab does not lose the way back. */
const useTokenHistory = create<Readonly<Record<string, readonly TokenChange[]>>>(() => ({}));

type Outcome = TokenSaveResult | { readonly status: "unsaved" };

/** A value that could not be saved. The control keeps showing it until the person decides. */
export interface TokenProblem extends TokenTarget {
  readonly value: string;
  readonly reason: Exclude<Outcome["status"], "saved">;
  /** What the file has instead, for `changed`. */
  readonly current: string | null;
  readonly replaces: readonly string[];
  readonly settle: (revision: number | null) => void;
}

const isSame = (left: TokenTarget, right: TokenTarget) =>
  left.scope === right.scope && left.name === right.name;

export interface TokenFileEditing {
  /** Tells this file from the same path in another copy of the project. */
  readonly historyKey: string;
  readonly path: string;
  readonly read: ProjectReadFileResult;
  /** The Files editor holds edits to it that are not saved yet. */
  readonly unsaved: boolean;
  readonly access: TokenFileAccess;
}

/** Saves values of one file in order, each on top of what the file holds at that moment. */
export function useLiveTokenEdits({
  historyKey,
  path,
  read,
  unsaved,
  access,
  panel,
}: TokenFileEditing & {
  /** Empty once the panel is closed, when it can no longer ask about a value. */
  readonly panel: RefObject<HTMLElement | null>;
}) {
  const gt = useGT();
  const history = useTokenHistory((state) => state[historyKey] ?? NO_CHANGES);
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const revision = useRef(0);
  /** How often each variable was sent, which tells an answer whether a newer value follows. */
  const sent = useRef<Readonly<Record<string, number>>>({});
  const [pending, setPending] = useState(0);
  const [problems, setProblems] = useState<readonly TokenProblem[]>([]);
  /** The text after this panel's last save, until the file's readers have a newer one. */
  const [own, setOwn] = useState<{
    readonly css: string;
    readonly over: ProjectReadFileResult | null;
    readonly revision: number;
  } | null>(null);
  const isEditedInFiles = useStableCallback(() => unsaved);

  const write = (token: TokenTarget, value: string, replaces: readonly string[]) => {
    const run = async (): Promise<Outcome> => {
      if (isEditedInFiles()) return { status: "unsaved" };
      const result = await saveToken(access.operations, token, value, replaces);
      if (result.status === "saved") {
        revision.current += 1;
        setOwn({
          css: result.css,
          over: access.shown(),
          revision: revision.current,
        });
      }
      access.refresh();
      return result;
    };
    setPending((count) => count + 1);
    const outcome = tail.current.then(run);
    tail.current = outcome;
    return outcome.finally(() => setPending((count) => count - 1));
  };

  /** Answers once the value is saved, or null once the person gave it up. */
  const save = async (
    token: TokenTarget,
    value: string,
    replaces: readonly string[],
  ): Promise<number | null> => {
    const key = JSON.stringify([token.scope, token.name]);
    const own = (sent.current[key] ?? 0) + 1;
    sent.current = { ...sent.current, [key]: own };
    setProblems((list) => list.filter((entry) => !isSame(entry, token)));
    const result = await write(token, value, replaces);
    if (result.status === "saved") {
      if (result.previous !== value) {
        useTokenHistory.setState((state) => ({
          [historyKey]: [
            ...(state[historyKey] ?? NO_CHANGES),
            { ...token, from: result.previous, to: value },
          ].slice(-UNDO_LIMIT),
        }));
      }
      return revision.current;
    }
    // The newer value reports for itself, on top of whatever the file holds then.
    if (own !== sent.current[key]) return null;
    if (panel.current === null) {
      toastManager.add({
        type: "error",
        title: gt`${{ name: token.name }} was not changed to ${{ value }}`,
        description: gt`${{ path }} could not be updated. Open Tokens to try again.`,
      });
      return null;
    }
    return new Promise((settle) => {
      setProblems((list) => [
        ...list,
        {
          ...token,
          value,
          reason: result.status,
          current: result.status === "changed" ? result.current : null,
          replaces: result.status === "changed" ? [result.current] : replaces,
          settle,
        },
      ]);
    });
  };

  const retry = async (problem: TokenProblem) => {
    problem.settle(await save(problem, problem.value, problem.replaces));
  };
  const giveUp = (problem: TokenProblem) => {
    setProblems((list) => list.filter((entry) => entry !== problem));
    problem.settle(null);
  };
  const commit = (token: TokenTarget, value: string, replaces: readonly string[]) => {
    // A new value for the same variable answers the question about the earlier one.
    for (const problem of problems) if (isSame(problem, token)) problem.settle(null);
    return save(token, value, replaces);
  };

  const last = history.at(-1);
  const undo = async () => {
    if (last === undefined || pending > 0) return;
    const result = await write(last, last.from, [last.to]);
    const { name, from } = last;
    if (result.status === "saved" || result.status === "changed" || result.status === "missing") {
      useTokenHistory.setState((state) => ({
        [historyKey]: (state[historyKey] ?? NO_CHANGES).filter((change) => change !== last),
      }));
    }
    if (result.status === "saved") {
      announce(gt`Undone. ${{ name }} is ${{ value: from }} again.`);
      return;
    }
    toastManager.add({
      type: result.status === "failed" ? "error" : "info",
      title: gt`${{ name }} was not undone`,
      description:
        result.status === "changed" || result.status === "missing"
          ? gt`It was changed elsewhere since, so that newer value stays.`
          : result.status === "unsaved"
            ? gt`${{ path }} has unsaved edits in Files. Save or discard them first.`
            : gt`${{ path }} could not be updated. Try again.`,
    });
  };

  return {
    css: own !== null && own.over === read ? own.css : read.contents,
    revision: own?.revision ?? 0,
    saving: pending > 0,
    problems,
    commit,
    retry,
    giveUp,
    undo: last === undefined ? null : undo,
  };
}
