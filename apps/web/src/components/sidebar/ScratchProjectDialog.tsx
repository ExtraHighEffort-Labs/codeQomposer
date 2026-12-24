import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { FolderPlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { canTurnThreadIntoProject } from "../../hooks/useThreadActions";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { scratchProjectDialogAtom } from "./scratchProjectDialogState";

export function ScratchProjectDialogHost() {
  const threadRef = useAtomValue(scratchProjectDialogAtom);
  return (
    threadRef && <ScratchProjectDialog key={scopedThreadKey(threadRef)} threadRef={threadRef} />
  );
}

function ScratchProjectDialog({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const thread = useThreadShell(threadRef);
  const canName =
    useServerConfigs().get(environmentId)?.environment.capabilities.namedProjectFromScratch ===
    true;
  const allowed = useAtomValue(projectEnvironment.createFromThread.permissionAtom(environmentId));
  const create = useAtomCommand(projectEnvironment.createFromThread, { reportFailure: false });
  const [edited, setEdited] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const name = canName ? (edited ?? thread?.title.slice(0, 90) ?? "") : (thread?.title ?? "");
  const ready = allowed && thread?.worktreePath && name.trim() && !saving;
  const close = () => {
    if (appAtomRegistry.get(scratchProjectDialogAtom) === threadRef) {
      appAtomRegistry.set(scratchProjectDialogAtom, null);
    }
  };
  const submit = async () => {
    if (!ready) return;
    if (!canTurnThreadIntoProject(threadRef)) {
      setError(gt`Could not turn thread into a project`);
      return;
    }
    setSaving(true);
    setError(null);
    const result = await create({
      environmentId,
      input: { threadId, ...(canName ? { title: name.trim() } : {}) },
    });
    if (result._tag === "Success") {
      close();
      toastManager.add({ type: "success", title: gt`Project created`, description: name.trim() });
      return;
    }
    setSaving(false);
    if (!isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not turn thread into a project`,
      );
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogPopup
        bottomStickOnMobile={false}
        initialFocus={field}
        showCloseButton={!saving}
        className="max-w-[25.625rem]"
      >
        <form
          className="cq-conversation-details"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <header>
            <FolderPlusIcon aria-hidden size={26} />
            <div>
              <DialogTitle>{gt`Turn into project`}</DialogTitle>
              <DialogDescription>
                {gt`Keep this folder’s conversations and files in place.`}
              </DialogDescription>
            </div>
          </header>
          <label className="grid gap-2">
            {gt`Project name`}
            <Input
              ref={field}
              size="lg"
              maxLength={90}
              value={name}
              readOnly={!canName || saving}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setEdited(event.currentTarget.value)}
            />
          </label>
          {thread?.worktreePath && (
            <p className="text-xs text-muted-foreground">{thread.worktreePath}</p>
          )}
          {!allowed ? (
            <p role="alert">{gt`This connection cannot change threads.`}</p>
          ) : !thread?.worktreePath || error ? (
            <p role="alert">{error ?? gt`Could not turn thread into a project`}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {gt`Cancel`}
            </Button>
            <Button type="submit" disabled={!ready}>
              {saving ? gt`Creating…` : gt`Create project`}
            </Button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
