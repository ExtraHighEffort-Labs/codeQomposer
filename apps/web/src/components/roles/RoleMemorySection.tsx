import { useAtomValue } from "@effect/atom-react";
import {
  hasAutoMemory,
  isArchivedRoleChat,
  readableRoleMemory,
  roleMemoryAfterSave,
  type RoleMemoryDraft,
  roleMemoryDraftState,
} from "@t3tools/client-runtime/state/role-cards";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  knowledgeRoleMemoryNoteId,
  type ProjectRole,
  ROLE_MEMORY_LIMIT,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BookOpenIcon, PencilIcon, RefreshCwIcon } from "lucide-react";
import { lazy, Suspense, useId, useRef } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";

import { requestConfirmDialog } from "~/confirmDialog";
import { useFeatures } from "~/state/features";
import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { useAtomCommand } from "~/state/use-atom-command";
import { openKnowledge } from "../knowledge/openKnowledge";
import { KnowledgeReceiptList } from "../knowledge/KnowledgeReceiptList";
import {
  type KnowledgeTarget,
  useBuiltInNotes,
  useKnowledgePanel,
} from "../knowledge/useKnowledgePanel";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const KnowledgeMarkdown = lazy(async () => ({
  default: (await import("../knowledge/KnowledgeMarkdown")).KnowledgeMarkdown,
}));

interface MemoryWork {
  readonly draft: RoleMemoryDraft | null;
  readonly error: string | null;
  readonly saving: boolean;
  readonly refreshing: boolean;
}

const NO_WORK: MemoryWork = { draft: null, error: null, saving: false, refreshing: false };

// Switching chats or panel tabs unmounts the editor while a draft or a request can still be open.
const useMemoryWork = create<ReadonlyMap<string, MemoryWork>>(() => new Map());

function memoryWork(key: string) {
  return useMemoryWork.getState().get(key) ?? NO_WORK;
}

function setMemoryWork(key: string, patch: Partial<MemoryWork>) {
  useMemoryWork.setState(
    (current) => new Map(current).set(key, { ...memoryWork(key), ...patch }),
    true,
  );
}

/** What this chat saved to the role's memory, each with its diff and a way back. */
function MemoryChanges({ noteId, ...target }: KnowledgeTarget & { readonly noteId: string }) {
  const gt = useGT();
  const { state } = useKnowledgePanel(target);
  const receipts = state?.receipts.filter((receipt) => receipt.noteId === noteId);
  if (!receipts?.length) return null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <h4 className="text-xs font-medium">{gt`Saved from this chat`}</h4>
      <KnowledgeReceiptList {...target} receipts={receipts} />
    </div>
  );
}

/** The role's working memory. The caller shows it only when the host keeps one. */
export function RoleMemorySection({
  role,
  path,
  threadRef,
  canOperate,
  locked,
  onAutomatic,
}: {
  readonly role: ProjectRole;
  readonly path: string;
  readonly threadRef: ScopedThreadRef;
  readonly canOperate: boolean;
  readonly locked: boolean;
  readonly onAutomatic: (on: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environmentId, threadId } = threadRef;
  const { projectId, id: roleId } = role;
  const features = useFeatures(environmentId);
  const builtInNotes = useBuiltInNotes(environmentId, projectId);
  const team = useEnvironmentQuery(
    roleEnvironment.state({ environmentId, input: { projectId, threadId } }),
  );
  const chatArchived = isArchivedRoleChat(team.data?.bindings ?? [], threadId);
  const query = useEnvironmentQuery(
    roleEnvironment.memory({ environmentId, input: { projectId, roleId } }),
  );
  const memory = query.data;
  const canSave = useAtomValue(roleEnvironment.saveMemory.permissionAtom(environmentId));
  const save = useAtomCommand(roleEnvironment.saveMemory, { reportFailure: false });
  const refresh = useAtomCommand(roleEnvironment.refreshMemory, { reportFailure: false });
  const key = JSON.stringify([environmentId, projectId, roleId]);
  const work = useMemoryWork((all) => all.get(key)) ?? NO_WORK;
  const { draft: stored, error, saving, refreshing } = work;
  const sectionRef = useRef<HTMLElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const editable = canSave && !role.archived;
  const draft = memory && stored ? roleMemoryDraftState(stored, memory) : null;
  const conflict = draft?.conflict === true && !saving;
  const text = memory ? readableRoleMemory(memory.content) : "";
  const marked = draft !== null && hasAutoMemory(draft.text);
  const tooLong = draft !== null && draft.text.length > ROLE_MEMORY_LIMIT;

  function startEditing() {
    if (!memory) return;
    flushSync(() =>
      setMemoryWork(key, { draft: { text: memory.content, base: memory }, error: null }),
    );
    sectionRef.current?.querySelector("textarea")?.focus();
  }

  function stopEditing() {
    flushSync(() => setMemoryWork(key, { draft: null, error: null }));
    editRef.current?.focus();
  }

  async function cancel() {
    if (draft?.dirty) {
      const discard = await requestConfirmDialog(gt`Discard your changes to this memory?`, {
        confirmLabel: gt`Discard`,
        cancelLabel: gt`Keep editing`,
      });
      // Only the text the question was about can be thrown away.
      if (discard === false || memoryWork(key).draft !== stored) return;
    }
    stopEditing();
  }

  async function submit() {
    if (!memory || !draft?.canSave || !editable || memoryWork(key).saving) return;
    const { text: sent } = draft;
    setMemoryWork(key, { saving: true, error: null });
    const result = await save({
      environmentId,
      input: { projectId, roleId, content: sent, expectedRevision: memory.revision },
    });
    if (result._tag === "Failure") {
      setMemoryWork(key, { saving: false, error: atomCommandFailureMessage(result, m) });
      return;
    }
    const section = sectionRef.current;
    const focused = section?.ownerDocument.activeElement;
    const left = roleMemoryAfterSave(memoryWork(key).draft, sent, memory.revision, result.value);
    flushSync(() => setMemoryWork(key, { saving: false, draft: left }));
    toastManager.add({ type: "success", title: gt`Memory saved` });
    // Someone who moved on while it saved keeps their place.
    if (!left && (focused === section?.ownerDocument.body || section?.contains(focused ?? null))) {
      editRef.current?.focus();
    }
  }

  async function refreshNow() {
    if (memoryWork(key).refreshing) return;
    setMemoryWork(key, { refreshing: true });
    const result = await refresh({ environmentId, input: { projectId, threadId } });
    setMemoryWork(key, { refreshing: false });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Memory wasn't updated`,
        description: atomCommandFailureMessage(result, m),
      });
      return;
    }
    const { status, source } = result.value;
    toastManager.add({
      type: status === "updated" ? "success" : "info",
      title: status === "updated" ? gt`Memory updated` : gt`Nothing new to save`,
      ...(source === "fallback" && {
        description: gt`The project's text generation model didn't answer, so only handoffs and clearly marked notes were used.`,
      }),
    });
  }

  return (
    <section
      ref={sectionRef}
      aria-labelledby={`${id}-title`}
      className="grid grid-cols-1 gap-2 rounded-lg border bg-card p-3"
    >
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-2 pointer-coarse:min-h-11">
        <h3 id={`${id}-title`} className="min-w-0 flex-1 font-medium">{gt`Memory`}</h3>
        {memory && !draft && editable && (
          <Button
            ref={editRef}
            size="compact"
            variant="outline"
            aria-label={gt`Edit memory`}
            onClick={startEditing}
          >
            <PencilIcon aria-hidden="true" />
            {gt`Edit`}
          </Button>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1 rounded-md bg-muted px-2 py-1 pointer-coarse:min-h-11">
        <code dir="ltr" className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
          {path}
        </code>
        {features.knowledge && builtInNotes && memory && memory.revision !== null && (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Open memory in Knowledge`}
                onClick={() => openKnowledge(threadRef, path)}
              />
            }
            label={gt`Open in Knowledge`}
          >
            <BookOpenIcon aria-hidden="true" />
          </SharedTooltipTrigger>
        )}
      </div>

      {query.error && (
        <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
          {query.error}
        </p>
      )}
      {!memory && !query.error && (
        <p role="status" className="text-xs text-muted-foreground">
          {gt`Loading memory…`}
        </p>
      )}

      {memory && draft && (
        <form
          aria-busy={saving}
          className="grid min-w-0 grid-cols-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {conflict && (
            <div className="grid grid-cols-1 gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
              <p role="alert">
                {gt`This memory changed while you were editing. Reload it, or keep your draft and replace the saved text.`}
              </p>
              <div className="flex flex-wrap gap-2 pointer-coarse:gap-y-4">
                <Button
                  size="compact"
                  variant="outline"
                  onClick={() =>
                    setMemoryWork(key, { draft: { text: memory.content, base: memory } })
                  }
                >
                  {gt({ context: "loads the latest saved text" })`Reload`}
                </Button>
                <Button
                  size="compact"
                  variant="ghost-muted"
                  onClick={() => setMemoryWork(key, { draft: { text: draft.text, base: memory } })}
                >
                  {gt`Keep my draft`}
                </Button>
              </div>
            </div>
          )}
          <Textarea
            aria-labelledby={`${id}-title`}
            aria-describedby={`${id}-count${marked ? ` ${id}-markers` : ""}`}
            aria-invalid={tooLong || undefined}
            size="sm"
            rows={8}
            readOnly={!editable}
            value={draft.text}
            onChange={(event) => setMemoryWork(key, { draft: draft.edit(event.target.value) })}
          />
          <p
            id={`${id}-count`}
            className={`text-xs tabular-nums ${tooLong ? "text-destructive-foreground" : "text-muted-foreground"}`}
          >
            {gt`${{ count: draft.text.length }} of ${{ limit: ROLE_MEMORY_LIMIT }} characters`}
            {tooLong && <span role="alert"> · {gt`Shorten it to save.`}</span>}
          </p>
          {marked && (
            <p id={`${id}-markers`} className="text-xs text-muted-foreground">
              {gt`Automatic updates only change the text between the two cq:auto-memory lines. Keep those lines.`}
            </p>
          )}
          {error && !conflict && (
            <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 pointer-coarse:gap-y-4">
            <Button
              size="compact"
              variant="outline"
              disabled={saving}
              onClick={() => void cancel()}
            >
              {gt`Cancel`}
            </Button>
            <Button
              size="compact"
              type="submit"
              disabled={saving || conflict || !draft.canSave || !editable}
            >
              {saving ? gt`Saving…` : gt`Save`}
            </Button>
          </div>
        </form>
      )}

      {memory &&
        !draft &&
        (text ? (
          <div
            role="region"
            aria-labelledby={`${id}-title`}
            tabIndex={0}
            className="max-h-72 min-w-0 overflow-y-auto rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <Suspense fallback={<p role="status">{gt`Loading memory…`}</p>}>
              <KnowledgeMarkdown content={text} notes={[]} onOpen={() => undefined} />
            </Suspense>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {gt`Nothing here yet. Decisions, active work and gotchas this role should remember will collect here.`}
          </p>
        ))}
      {memory?.updatedAt && !draft && (
        <p className="text-xs text-muted-foreground">
          {gt`Last updated`} <RelativeTime timestamp={memory.updatedAt} />
        </p>
      )}
      {features.knowledge && builtInNotes && !draft && (
        <MemoryChanges
          threadRef={threadRef}
          projectId={projectId}
          noteId={knowledgeRoleMemoryNoteId(roleId)}
        />
      )}

      <div className="grid grid-cols-1 gap-2 border-t pt-2">
        <label className="flex min-h-8 cursor-pointer items-center gap-3 pointer-coarse:min-h-11">
          <span className="min-w-0 flex-1 font-medium">{gt`Update memory automatically`}</span>
          <Switch
            checked={role.autoRefreshMemory}
            disabled={locked}
            aria-label={gt`Update memory automatically`}
            aria-describedby={`${id}-automatic`}
            onCheckedChange={onAutomatic}
          />
        </label>
        <p id={`${id}-automatic`} className="text-xs text-muted-foreground">
          {memory?.automatic === false
            ? gt`This project's Strict write policy leaves updates to Refresh now. Refresh uses the project's text generation model.`
            : gt`Saves what matters from this role's chat after handoffs and before a long chat is compacted. Uses the project's text generation model.`}
        </p>
        {canOperate && !role.archived && !chatArchived && (
          <div>
            <Button
              size="compact"
              variant="outline"
              disabled={refreshing}
              onClick={() => void refreshNow()}
            >
              <RefreshCwIcon aria-hidden="true" />
              {refreshing ? gt`Updating…` : gt`Refresh now`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
