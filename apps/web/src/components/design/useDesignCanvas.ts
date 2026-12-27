import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { DesignError } from "@t3tools/contracts";
import type { DesignMove, DesignSelection } from "@t3tools/shared/htmlRender";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { type RefObject, useState } from "react";

import { announce } from "~/lib/announce";
import { toastManager } from "../ui/toast";
import type { DesignChoice, DesignFrameHandle, DesignMoved } from "./DesignFrame";
import type { DesignText } from "./designText.logic";
import type { DesignEdits } from "./useDesignEdits";
import type { DesignTextEditing } from "./useDesignText";

const isDesignError = Schema.is(DesignError);
const MOVES = "design-moves";

/** What is chosen on the page, its text and its place. */
export function useDesignCanvas({
  edits,
  text,
  frame,
  running,
}: {
  readonly edits: DesignEdits;
  readonly text: DesignTextEditing;
  readonly frame: RefObject<DesignFrameHandle | null>;
  /** The agent is changing this page. */
  readonly running: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [selection, setSelection] = useState<DesignSelection | null>(null);
  const chosen = text.draft === null ? null : selection;
  /** Why an element's text can't be typed over. */
  const refusalOf = (element: Pick<DesignSelection, "blocked"> | null) => {
    switch (element?.blocked) {
      case "mixed":
        return gt`This text is split by other elements, so it can't be changed here.`;
      case "drawing":
        return gt`This text is part of a drawing, so it can't be changed here.`;
      case "picture":
        return gt`This is a picture, so it has no text to change.`;
      case "field":
        return gt`This is a form field. Its text can't be changed here.`;
      case "styled":
        return gt`The page's styles add this text, so it can't be changed here.`;
      default:
        return null;
    }
  };

  const onSelect = async (element: DesignSelection | null, { edit, restored }: DesignChoice) => {
    if (!restored && !(await text.pick(element, edit && element?.blocked === null))) {
      // The text still being changed keeps the page's outline.
      if (text.draft) frame.current?.select(text.draft.designId);
      return;
    }
    setSelection(element);
    frame.current?.note(refusalOf(element));
  };
  const onMove = async (move: DesignMove, shown: number): Promise<DesignMoved | null> => {
    const { designId, place, targetId, position, count } = move;
    let expected = shown;
    const result = await edits.apply({ _tag: "move", designId, place, targetId }, () => {
      expected = edits.follow(shown);
      return expected;
    });
    if (result._tag === "Success") {
      announce(gt`Moved to ${{ position }} of ${{ count }}`, MOVES);
      return { revision: result.value.revision, exact: expected === shown };
    }
    if (isAtomCommandInterrupted(result)) return null;
    const cause = squashAtomCommandFailure(result);
    const detail = thrownErrorMessage(cause, m);
    toastManager.add({
      type: "error",
      title: gt`It was not moved`,
      ...(isDesignError(cause) && cause.reason === "conflict"
        ? { description: gt`The design changed at the same moment. Try again on the new page.` }
        : detail
          ? { description: detail }
          : {}),
    });
    return null;
  };

  return {
    chosen,
    refusal: refusalOf(chosen),
    movable: !running,
    onSelect: (element: DesignSelection | null, choice: DesignChoice) =>
      void onSelect(element, choice),
    onMove,
    onMoveEnd: (later: boolean) =>
      announce(later ? gt`Already last here` : gt`Already first here`, MOVES),
    step: (later: boolean) => frame.current?.step(later),
    /** Chooses the element around this one. */
    selectOuter: () => {
      if (chosen?.outer) frame.current?.select(chosen.outer);
    },
    /** Chooses text from the list and starts typing in it. */
    type: async (element: DesignText) => {
      if (await text.pick(element, true)) frame.current?.select(element.designId);
    },
    clear: () => {
      setSelection(null);
      frame.current?.clearSelection();
    },
  };
}

export type DesignCanvas = ReturnType<typeof useDesignCanvas>;
