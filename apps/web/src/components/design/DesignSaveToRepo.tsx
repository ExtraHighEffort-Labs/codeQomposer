import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { DesignSaveToRepoInput, DesignSaveToRepoResult } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CircleCheckIcon, FolderDownIcon, TriangleAlertIcon } from "lucide-react";
import { useContext, useId, useState } from "react";

import { announce } from "~/lib/announce";
import { designEnvironment } from "~/state/design";
import { useProject, useThreadWorkspace } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { DesignStudio } from "./designStudio";
import { projectStyleFileAtom } from "./useProjectStyle";

type RepoFile = DesignSaveToRepoInput["files"][number];

const FILES = ["DESIGN.md", "tokens.css"] as const satisfies readonly RepoFile[];

/** Copies the draft's style into the project. Only this button does: no agent tool can. */
export function DesignSaveToRepo({
  studio,
}: {
  readonly studio: Pick<DesignStudio, "threadRef" | "state">;
}) {
  const gt = useGT();
  const { environmentId } = studio.threadRef;
  const allowed = useAtomValue(designEnvironment.saveToRepo.permissionAtom(environmentId));
  const workspace = useThreadWorkspace(studio.threadRef);
  const project = useProject(
    workspace ? scopeProjectRef(environmentId, workspace.projectId) : null,
  );
  const [open, setOpen] = useState(false);
  const [visit, setVisit] = useState(0);
  const root = workspace?.worktreePath ?? project?.workspaceRoot;
  const files = FILES.filter((file) => studio.state?.files.some((entry) => entry.file === file));
  if (root === undefined || files.length === 0) return null;
  if (!allowed) {
    const reason = gt`This connection can't change files in the project.`;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="xs"
              variant="outline"
              // Kept pressable, so the reason can be reached by keyboard and shown on tap.
              aria-disabled
              aria-description={reason}
              onClick={() => toastManager.add({ type: "info", title: reason })}
            />
          }
        >
          <FolderDownIcon aria-hidden="true" />
          {gt`Save to repo…`}
        </TooltipTrigger>
        <TooltipPopup>{reason}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setVisit(visit + 1);
          setOpen(true);
        }}
      >
        <FolderDownIcon aria-hidden="true" />
        {gt`Save to repo…`}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <SaveToRepoSteps
            key={visit}
            studio={studio}
            root={root}
            files={files}
            onClose={() => setOpen(false)}
          />
        </DialogPopup>
      </Dialog>
    </>
  );
}

function SaveToRepoSteps({
  studio,
  root,
  files,
  onClose,
}: {
  readonly studio: Pick<DesignStudio, "threadRef" | "state">;
  readonly root: string;
  readonly files: readonly RepoFile[];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = studio.threadRef;
  const fieldId = useId();
  const registry = useContext(RegistryContext);
  const runSave = useAtomCommand(designEnvironment.saveToRepo, { reportFailure: false });
  const [chosen, setChosen] = useState<readonly RepoFile[]>(files);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the project has now, and the draft revision both steps save from. */
  const [result, setResult] = useState<(DesignSaveToRepoResult & { revision: number }) | null>(
    null,
  );
  const separator = root.includes("\\") ? "\\" : "/";
  const pathOf = (file: RepoFile) => `${root.replace(/[\\/]+$/, "")}${separator}${file}`;

  const save = async (wanted: readonly RepoFile[], revision: number, overwrite: boolean) => {
    if (saving || wanted.length === 0) return;
    setSaving(true);
    setError(null);
    const saved = await runSave({
      environmentId,
      input: { threadId, revision, files: [...wanted], overwrite },
    });
    setSaving(false);
    if (saved._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(saved), m) ??
          gt`The files could not be saved. Try again.`,
      );
      return;
    }
    for (const file of saved.value.written) {
      registry.refresh(projectStyleFileAtom(environmentId, root, file));
    }
    announce(
      saved.value.conflicts.length > 0
        ? gt`Your project already has a different version. Nothing was replaced.`
        : gt`Saved to the repo`,
    );
    setResult({
      written: [...(result?.written ?? []), ...saved.value.written],
      conflicts: saved.value.conflicts,
      revision,
    });
  };

  const alert =
    error === null ? null : (
      <p role="alert" className="text-destructive-foreground text-sm">
        {error}
      </p>
    );
  const paths = (list: readonly RepoFile[]) => (
    <ul className="flex flex-col gap-1">
      {list.map((file) => (
        <li key={file} dir="ltr" className="font-mono text-xs wrap-anywhere">
          {pathOf(file)}
        </li>
      ))}
    </ul>
  );

  if (result === null)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{gt`Save this style to the repo`}</DialogTitle>
          <DialogDescription>
            {gt`This writes the files below into your project. The prototype stays outside it, and nothing is committed.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {files.map((file) => (
              <Label key={file} className="flex items-start" htmlFor={`${fieldId}-${file}`}>
                <Checkbox
                  id={`${fieldId}-${file}`}
                  checked={chosen.includes(file)}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setChosen(
                      files.filter((name) => (name === file ? checked : chosen.includes(name))),
                    )
                  }
                />
                <span className="flex min-w-0 flex-col gap-1">
                  {file}
                  <span
                    dir="ltr"
                    className="font-mono font-normal text-muted-foreground text-xs wrap-anywhere"
                  >
                    {pathOf(file)}
                  </span>
                </span>
              </Label>
            ))}
            {alert}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {gt`Cancel`}
          </Button>
          <DialogAction
            disabled={saving || chosen.length === 0 || studio.state === null}
            onClick={() => {
              if (studio.state) void save(chosen, studio.state.revision, false);
            }}
          >
            {saving ? gt`Saving…` : gt`Save to repo`}
          </DialogAction>
        </DialogFooter>
      </>
    );

  const { written, conflicts, revision } = result;
  const saved = written.length > 0 && (
    <div className="flex items-start gap-2.5 text-sm">
      <CircleCheckIcon aria-hidden="true" className="size-4 flex-none text-success-foreground" />
      <div className="flex min-w-0 flex-col gap-1">
        <p>{gt`Saved in your project:`}</p>
        {paths(written)}
      </div>
    </div>
  );
  if (conflicts.length > 0)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{gt`Replace what is already there?`}</DialogTitle>
          <DialogDescription>
            {gt`Your project already has a different version. It was left alone. Replacing it overwrites the whole file.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex items-start gap-2.5 text-sm">
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-4 flex-none text-warning-foreground"
              />
              <div className="flex min-w-0 flex-col gap-1">
                <p>{gt`Not replaced:`}</p>
                {paths(conflicts)}
              </div>
            </div>
            {saved}
            {alert}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="destructive-outline"
            disabled={saving}
            onClick={() => void save(conflicts, revision, true)}
          >
            {saving
              ? gt`Replacing…`
              : conflicts.length === 1
                ? gt`Replace ${{ file: conflicts[0]! }}`
                : gt`Replace both files`}
          </Button>
          <DialogAction autoFocus disabled={saving} onClick={onClose}>
            {gt`Keep the project's`}
          </DialogAction>
        </DialogFooter>
      </>
    );
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Style saved`}</DialogTitle>
        <DialogDescription>
          {gt`The files are in your project, not committed yet. You can review them in Changes.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div role="status">{saved}</div>
      </DialogPanel>
      <DialogFooter>
        <DialogAction autoFocus onClick={onClose}>{gt`Done`}</DialogAction>
      </DialogFooter>
    </>
  );
}
