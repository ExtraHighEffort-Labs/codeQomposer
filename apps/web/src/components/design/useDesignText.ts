import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type DesignEditAction, DesignError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { create } from "zustand";

import { announce } from "~/lib/announce";
import { designEnvironment } from "~/state/design";
import { useEnvironmentQuery } from "~/state/query";
import type { DesignStudio } from "./designStudio";
import {
  type DesignText,
  type DesignTextDraft,
  followPage,
  isOvertaken,
  isTouched,
  readableText,
  readDesignTexts,
} from "./designText.logic";
import type { DesignEdits } from "./useDesignEdits";

const isDesignError = Schema.is(DesignError);

interface TextEdit {
  readonly draft: DesignTextDraft | null;
  readonly saving: boolean;
  readonly error: string | null;
}
const NO_EDIT: TextEdit = { draft: null, saving: false, error: null };

/** By chat and outside the Design tab, which goes away whenever another tab or chat is shown. */
const useTextEdits = create<Readonly<Record<string, TextEdit>>>(() => ({}));

/**
 * The element being edited in the draft. What the user typed survives every new revision, and
 * leaving the tab or the chat.
 */
export function useDesignText({
  studio,
  enabled,
  edits,
}: {
  readonly studio: Pick<DesignStudio, "threadRef" | "state">;
  readonly enabled: boolean;
  readonly edits: DesignEdits;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = studio.threadRef;
  const key = scopedThreadKey(studio.threadRef);
  const { draft: kept, saving, error } = useTextEdits((all) => all[key] ?? NO_EDIT);
  const update = (change: Partial<TextEdit>) =>
    useTextEdits.setState((all) => ({ [key]: { ...(all[key] ?? NO_EDIT), ...change } }));
  /** Counts the times the user asked to type, each of which moves the focus to the field. */
  const [typing, setTyping] = useState(0);
  const query = useEnvironmentQuery(
    enabled || kept !== null
      ? revisionedQuery(
          designEnvironment.file({ environmentId, input: { threadId, file: "index.html" } }),
          String(studio.state?.revision ?? 0),
        )
      : null,
  );
  const page = query.data;
  const texts = page === null ? null : readDesignTexts(page.content);
  /** Undefined until a page at least as new as the draft's is here; null once the element is gone. */
  const current =
    kept === null || page === null || texts === null || page.revision < kept.revision
      ? undefined
      : (texts.find(({ designId }) => designId === kept.designId) ?? null);
  const draft = kept !== null && current && !saving ? followPage(kept, current) : kept;
  const touched = draft !== null && isTouched(draft);
  const overtaken = touched && current ? isOvertaken(draft, current) : false;

  const open = (element: DesignText | null) => {
    update({
      error: null,
      draft: element && {
        ...element,
        base: { text: element.text, href: element.href },
        revision: studio.state?.revision ?? 0,
      },
    });
  };
  /** `over` replaces a change made on the page meanwhile. Answers whether nothing is left unsaved. */
  const save = async (over = false): Promise<boolean> => {
    if (saving) return false;
    if (draft === null || !touched) {
      open(null);
      return true;
    }
    if (!page || current === undefined) {
      update({ error: gt`The page is still loading. Try again in a moment.` });
      return false;
    }
    if (current === null || (overtaken && !over)) return false;
    // The link goes first: it is the one the server can refuse.
    const actions: Array<{ readonly field: "text" | "href"; readonly action: DesignEditAction }> =
      [];
    const { designId, text, href } = draft;
    if (href !== null && href !== draft.base.href)
      actions.push({ field: "href", action: { _tag: "set-link", designId, href } });
    if (text !== null && text !== draft.base.text)
      actions.push({ field: "text", action: { _tag: "set-text", designId, text } });
    const base: { text: string | null; href: string | null } = { ...draft.base };
    update({ draft, saving: true, error: null });
    let revision = page.revision;
    for (const { field, action } of actions) {
      const seen = revision;
      // A move the user made on this page can still be on its way.
      const result = await edits.apply(action, () => edits.follow(seen));
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        update({
          saving: false,
          error:
            isDesignError(cause) && cause.reason === "conflict"
              ? gt`The design changed at the same moment. Your text is still here. Check it, then save again.`
              : (thrownErrorMessage(cause, m) ?? gt`Your change was not saved. Try again.`),
        });
        return false;
      }
      revision = result.value.revision;
      base[field] = draft[field];
      update({ draft: { ...draft, base: { ...base }, revision } });
    }
    update(NO_EDIT);
    announce(gt`Change saved`);
    return true;
  };

  return {
    draft,
    typing,
    texts,
    loadError: page === null ? query.error : null,
    reload: query.refresh,
    saving,
    error,
    touched,
    /** The element left the page while its text was being changed. */
    gone: current === null,
    /** What the page says now, where the user is also changing it. */
    overtakenBy: overtaken && current ? current : null,
    change: (value: Partial<Pick<DesignText, "text" | "href">>) => {
      update({ error: null, draft: draft && { ...draft, ...value } });
    },
    save,
    cancel: () => open(null),
    /** Drops what was typed for what the page says now. */
    takePage: () => open(current ?? null),
    /** Moves to another element, after saving the one being changed. `type` goes to its field. */
    pick: async (element: DesignText | null, type = false) => {
      if (element !== null && element.designId === draft?.designId) {
        if (type) setTyping((count) => count + 1);
        return true;
      }
      if (saving) return false;
      if (touched && !(await save())) {
        announce(gt`Your change is not saved yet. Save or cancel it first.`);
        return false;
      }
      open(
        element && {
          designId: element.designId,
          tag: element.tag,
          text: readableText(element),
          href: element.href,
        },
      );
      setTyping((count) => (type ? count + 1 : 0));
      return true;
    },
  };
}

export type DesignTextEditing = ReturnType<typeof useDesignText>;
