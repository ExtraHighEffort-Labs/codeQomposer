import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import {
  threadUndoLabel,
  threadUndoNoticeSummary,
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { primaryServerKeybindingsAtom } from "../../state/server";
export function SidebarThreadUndoNotice() {
  const notice = useThreadUndoNotice((s) => s.notice);
  const [dismissed, setDismissed] = useState<typeof notice>(null);
  const bindings = useAtomValue(primaryServerKeybindingsAtom);
  const m = useMessages();
  const gt = useGT();
  if (!notice || notice === dismissed) return null;
  return (
    <div className="cq-library-undo" data-thread-selection-safe="">
      <span>{threadUndoNoticeSummary(notice, m)}</span>
      <button
        type="button"
        onClick={undoLatestThreadAction}
        aria-label={threadUndoLabel(bindings, m)}
      >
        {gt`Undo`}
      </button>
      <button type="button" onClick={() => setDismissed(notice)} aria-label={gt`Dismiss`}>
        <XIcon size={14} aria-hidden />
      </button>
    </div>
  );
}
