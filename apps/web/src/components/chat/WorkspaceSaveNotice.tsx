import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";
import {
  flushComposerDraftPersistence,
  getComposerDraftPersistenceDiagnostics,
  subscribeComposerDraftPersistenceDiagnostics,
} from "../../composerDraftStore";
import { Button } from "../ui/button";
import { flushWorkspace, useWorkspaceSaveFailure } from "./workspacePersistence";

function readDraftFailure() {
  const status = getComposerDraftPersistenceDiagnostics();
  return status.failed || !status.durable ? (status.failureReason ?? "write-failed") : null;
}

export function WorkspaceSaveNotice() {
  const gt = useGT();
  const draft = useSyncExternalStore(
    subscribeComposerDraftPersistenceDiagnostics,
    readDraftFailure,
    readDraftFailure,
  );
  const workspace = useWorkspaceSaveFailure();
  const reason = draft ?? workspace;
  if (!reason) return null;
  const incompatible = reason === "incompatible-version" || reason === "incompatible";
  const message = incompatible
    ? gt`A newer version saved work here. Copy unsent text before closing and reopen with that version.`
    : reason === "corrupt"
      ? gt`Some saved work couldn’t be read. The original was kept. Copy unsent text before closing.`
      : reason === "quota"
        ? gt`Browser storage is full. Copy unsent text before closing, or free space and try again.`
        : draft
          ? gt`Drafts couldn’t be saved on this device. Copy unsent text before closing.`
          : gt`Some tabs or reading positions couldn’t be saved on this device.`;
  return (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-foreground"
    >
      <span className="min-w-0 flex-1">{message}</span>
      {!incompatible && reason !== "corrupt" && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            flushComposerDraftPersistence();
            flushWorkspace();
          }}
        >
          {gt`Retry save`}
        </Button>
      )}
    </div>
  );
}
