import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { Columns2Icon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { Button } from "../ui/button";
import { draftFanoutSelectionsAtom } from "./chatViewSend";
import { resultName, type Comparison } from "./modelComparison.logic";
import type { ComparisonRow } from "./modelComparisonTypes";

export function ModelComparisonFollowUp({
  group,
  rows,
  picked,
  allowAll,
  onOpen,
  onOpened,
}: {
  group: Comparison;
  rows: readonly ComparisonRow[];
  picked: ThreadId | null;
  allowAll: boolean;
  onOpen: (id: ThreadId, destination: "chat") => void;
  onOpened: () => void;
}) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const target = choice ?? picked ?? "";
  const id = allowAll || target ? target : (rows[0]?.run.threadId ?? "");
  const single = rows.find((row) => row.run.threadId === id);
  async function open() {
    if (!text.trim() || opening || (id && !single)) return;
    const store = useComposerDraftStore.getState();
    if (single) {
      const before = store.getComposerDraft(single.ref)?.prompt;
      store.setPrompt(single.ref, before ? before + "\n\n" + text : text);
      onOpen(single.run.threadId, "chat");
      return;
    }
    setOpening(true);
    const result = await newThread(scopeProjectRef(group.environmentId, group.projectId), {
      branch: group.branch,
      envMode: "worktree",
      startFromOrigin: group.startFromOrigin,
      fresh: true,
      prompt: text,
      onPromptSeeded: ({ draftId, threadId }) => {
        store.addThreadContexts(
          draftId,
          rows.map((row) => threadContextRecord(row.ref, row.shell?.title ?? row.label)),
          { insertAtCaret: false },
        );
        appAtomRegistry.set(
          draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(group.environmentId, threadId))),
          rows.map(({ run }) => createModelSelection(run.instanceId, run.model)),
        );
      },
    }).catch(() => null);
    if (result?.promptSeeded) onOpened();
    else {
      setOpening(false);
      setFailed(true);
    }
  }
  return (
    <div data-cmp-follow="">
      <textarea
        rows={2}
        aria-label={gt`Follow-up`}
        disabled={opening}
        placeholder={
          single
            ? gt`Follow up with ${{ name: resultName(single, rows) }}…`
            : gt`Reply to all, or pick a model…`
        }
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {failed && <p role="alert">{gt`Could not open a new draft. Your prompt is still here.`}</p>}
      <div>
        <Columns2Icon aria-hidden size={14} />
        <select
          aria-label={gt`Follow up with`}
          value={id}
          disabled={opening}
          onChange={(event) => setChoice(event.target.value)}
        >
          {allowAll && <option value="">{gt`All ${{ count: rows.length }} models`}</option>}
          {rows.map((row) => (
            <option key={row.run.threadId} value={row.run.threadId}>
              {row.label}
            </option>
          ))}
        </select>
        <Button
          size="xs"
          disabled={!text.trim() || opening || (!!id && !single)}
          onClick={() => void open()}
        >
          <PencilIcon aria-hidden />
          {gt`Open draft`}
        </Button>
      </div>
    </div>
  );
}
