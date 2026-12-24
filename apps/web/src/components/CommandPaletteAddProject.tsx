import { projectCloneProgressSummary } from "@t3tools/client-runtime/contract-labels";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AddProjectRemoteSource,
  getNewProjectPathPreview,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  getNewProjectRepository,
  type NewProjectPublishTarget,
} from "@t3tools/client-runtime/operations/projects";
import {
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type EnvironmentId,
  type ProjectId,
  projectCloneDisplayName,
  type ScopedProjectRef,
  type SourceControlProviderKind,
} from "@t3tools/contracts";
import {
  BanIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  CloudUploadIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  HourglassIcon,
  LinkIcon,
  LockIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { T, useGT, useMessages, type M } from "gt-react";

import { sourceControlIcon } from "~/sourceControlPresentation";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useRemoveClonedProject } from "../hooks/useRemoveClonedProject";
import { newProjectId } from "../lib/utils";
import { useProject, waitForProject } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { useProjectClone } from "../state/projectClones";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import { ITEM_ICON_CLASS } from "./CommandPalette.logic";
import {
  type CloneTarget,
  cloneDestination,
  cloneFolderProblem,
  cloneProgressState,
  cloneRemoteUrl,
  defaultCloneFolder,
  sameCloneTarget,
} from "./CommandPaletteAddProject.logic";
import type { FolderLocation } from "./ProjectFolderPicker";
import { placeName } from "./ProjectFolderPicker.logic";
import { RepositoryBrowser } from "./RepositoryBrowser";
import { suggestAppAccessForRemote } from "./sourceControlAppAccessToast";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Kbd, KbdGroup } from "./ui/kbd";
import { Label } from "./ui/label";
import { PickerRowContent } from "./ui/picker-row-content";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Spinner } from "./ui/spinner";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

export function remoteProjectSourceIcon(
  source: AddProjectRemoteSource,
  className: string,
): ReactNode {
  if (source === "url") return <LinkIcon className={className} />;
  const Icon = sourceControlIcon(sourceControlClients.get(source));
  return <Icon className={className} />;
}

export function sourceControlHostIcon(
  definition: NewProjectPublishTarget["definition"],
  className: string,
): ReactNode {
  const Icon = sourceControlIcon(definition);
  return <Icon className={className} />;
}

/** The input's trailing submit button for the add-project, clone, and new-project flows. */
export function CommandPaletteSubmitButton(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly shortcutLabel: string;
  readonly ariaLabel: string;
  readonly tooltip: ReactNode;
  readonly disabled: boolean;
  readonly onSubmit: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          id={props.id}
          variant="outline"
          size="xs"
          className="absolute inset-e-2.5 top-1/2 -translate-y-1/2"
          aria-label={props.ariaLabel}
          disabled={props.disabled}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={props.onSubmit}
        />
      }
      label={props.tooltip}
    >
      <span>{props.label}</span>
      <KbdGroup className="pointer-events-none -me-0.5">
        <Kbd>{props.shortcutLabel}</Kbd>
      </KbdGroup>
    </SharedTooltipTrigger>
  );
}

/**
 * Picks which host a new project publishes to. The row it sits in toggles on click, so the
 * picker keeps its clicks to itself. The row also cancels pointerdown to keep focus in the
 * input, which drops the mousedown Select opens on, so the picker opens on click instead.
 */
export function NewProjectPublishHostPicker(props: {
  readonly disabled: boolean;
  readonly targets: ReadonlyArray<NewProjectPublishTarget>;
  readonly value: SourceControlProviderKind;
  readonly onValueChange: (kind: SourceControlProviderKind) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <span
      className="flex"
      onClick={(event) => {
        event.stopPropagation();
        // React bubbles the popup's clicks here through its portal; only the
        // trigger opens the picker.
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (!props.disabled) setOpen(true);
      }}
    >
      <Select
        disabled={props.disabled}
        open={open}
        onOpenChange={setOpen}
        value={props.value}
        onValueChange={(kind) => {
          if (kind !== null) props.onValueChange(kind);
        }}
      >
        <SelectTrigger size="xs" variant="ghost" aria-label={gt`Host for the new repository`}>
          <SelectValue>
            {(kind: SourceControlProviderKind) => sourceControlClients.get(kind).label}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {props.targets.map((target) => (
            <SelectItem key={target.definition.kind} hideIndicator value={target.definition.kind}>
              <span className="inline-flex items-center gap-1.5">
                {sourceControlHostIcon(target.definition, "size-3.5")}
                {target.definition.label}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </span>
  );
}

export function NewProjectSummary(props: {
  readonly name: string;
  readonly pathPreview: string;
  readonly projectsRoot: string | null;
  readonly environmentLabel: string | null;
}) {
  const gt = useGT();
  const environment = props.environmentLabel;
  return (
    <div className="p-2 pb-0">
      <div className="flex min-h-8 items-center rounded-sm px-2 py-1.5">
        <PickerRowContent
          variant="palette"
          icon={<FolderGit2Icon className={ITEM_ICON_CLASS} />}
          title={
            <span className="truncate" dir={textDirection(props.name)}>
              {props.name.length > 0 ? props.name : gt`New project`}
            </span>
          }
          description={
            <span className="truncate text-muted-foreground/85 text-xs">
              {props.name.length > 0
                ? environment === null
                  ? gt`Creates ${{ path: props.pathPreview }}`
                  : gt`Creates ${{ path: props.pathPreview }} on ${{ environment }}`
                : environment === null
                  ? gt`Goes in ${{ root: String(props.projectsRoot) }}`
                  : gt`Goes in ${{ root: String(props.projectsRoot) }} on ${{ environment }}`}
            </span>
          }
        />
      </div>
    </div>
  );
}

export function RemoteRepositorySummary(props: {
  readonly source: AddProjectRemoteSource;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <div className="shrink-0 p-2 pb-0">
      <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">
        <T>Repository</T>
      </div>
      <div className="flex min-h-8 items-center rounded-sm px-2 py-1.5">
        <PickerRowContent
          variant="palette"
          icon={remoteProjectSourceIcon(props.source, ITEM_ICON_CLASS)}
          title={
            <span dir="auto" className="truncate">
              {props.title}
            </span>
          }
          description={
            <span className="truncate text-muted-foreground/85 text-xs">{props.description}</span>
          }
        />
      </div>
    </div>
  );
}

const ICON = "size-4 shrink-0";

function failureText(cause: unknown, fallback: string, m: M): string {
  return thrownErrorMessage(cause, m) ?? fallback;
}

function locationLabel(location: FolderLocation): string {
  return location.place === location.machine.host
    ? location.place.label
    : `${location.machine.host.label} · ${placeName(location.place)}`;
}

/**
 * C03 · Clone or create a project on the machine and folder the folder browser shows, then
 * optionally publish it. The local add and the remote publish are separate requests: a failed
 * publish never creates the project again, and a cancelled or failed clone never shows as added.
 */
export function CloneOrCreateProject(props: {
  readonly method: "open" | "create" | "clone";
  readonly location: FolderLocation;
  readonly onOpened?: (projectRef: ScopedProjectRef) => void;
}) {
  const gt = useGT();
  const id = useId();
  const mode = props.method;
  return (
    <section className="s2-c03" data-stage2="C03" aria-labelledby={`${id}-title`}>
      <h3 className="sr-only" id={`${id}-title`}>
        {mode === "clone" ? gt`Clone a repository` : gt`Create a new project`}
      </h3>
      <div hidden={mode !== "clone"}>
        <CloneProjectForm
          active={mode === "clone"}
          location={props.location}
          onOpened={props.onOpened}
        />
      </div>
      <div hidden={mode !== "create"}>
        <CreateProjectForm location={props.location} onOpened={props.onOpened} />
      </div>
    </section>
  );
}

function Notice(props: {
  readonly tone: "busy" | "ok" | "wait" | "bad";
  readonly icon: ReactNode;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="s2-c03-notice" data-tone={props.tone}>
      <p className="s2-c03-notice-title">
        {props.icon}
        <span>{props.title}</span>
      </p>
      {props.children ? <p className="s2-c03-notice-body">{props.children}</p> : null}
    </div>
  );
}

interface StartedClone {
  readonly target: CloneTarget;
  readonly ref: ScopedProjectRef;
  readonly where: string;
}

function CloneProjectForm(props: {
  readonly active: boolean;
  readonly location: FolderLocation;
  readonly onOpened?: ((projectRef: ScopedProjectRef) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { location } = props;
  const { place } = location;
  const where = locationLabel(location);
  const startClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const cancelClone = useAtomCommand(sourceControlEnvironment.cancelProjectClone, {
    reportFailure: false,
  });
  const retryClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const removeClonedProject = useRemoveClonedProject();
  const handleNewThread = useNewThreadHandler();
  const urlRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const destRef = useRef<HTMLParagraphElement>(null);
  const inFlight = useRef(false);

  const [url, setUrl] = useState("");
  const [folderOverride, setFolderOverride] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ url?: string | undefined; folder?: string | undefined }>(
    {},
  );
  const [started, setStarted] = useState<StartedClone | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [pending, setPending] = useState<"start" | "retry" | "remove" | null>(null);
  const [cancelSent, setCancelSent] = useState<ProjectId | null>(null);

  const snapshot = useProjectClone(started?.ref ?? null);
  const listed = useProject(started?.ref ?? null);
  const progress = started ? cloneProgressState(snapshot) : null;
  const running = progress?.kind === "starting" || progress?.kind === "running";
  const busy = pending !== null || running;

  const remoteUrl = cloneRemoteUrl(url);
  const folder = folderOverride ?? defaultCloneFolder(remoteUrl, place.ghqCloneLayout);
  const parent = location.problem ? null : (location.resolvedPath ?? location.path);
  const destinationPath =
    parent && folder && cloneFolderProblem(folder) === null
      ? resolveProjectPathForDispatch(cloneDestination(parent, folder), null, place.platform)
      : null;
  const target: CloneTarget | null =
    remoteUrl && destinationPath
      ? { environmentId: place.environmentId, remoteUrl, destinationPath }
      : null;
  const destProblem = !place.connected
    ? gt`${{ place: where }} is offline. Nothing can be cloned there until it reconnects.`
    : !place.canClone
      ? gt`This connection needs permission to write source control and add projects.`
      : parent === null
        ? gt`Choose a folder in the folder browser first.`
        : null;
  const retrySame =
    (progress?.kind === "failed" || progress?.kind === "cancelled") &&
    sameCloneTarget(started?.target ?? null, target);

  const validate = () => {
    const next: { url?: string; folder?: string } = {};
    if (!url.trim()) {
      next.url = gt`Enter a repository address, like https://host/owner/name.git or owner/name.`;
    } else if (!remoteUrl) {
      next.url = gt`That doesn't look like a repository address. Try https://host/owner/name.git or owner/name.`;
    }
    const folderIssue = remoteUrl ? cloneFolderProblem(folder) : null;
    if (folderIssue === "empty") next.folder = gt`Name the folder.`;
    else if (folderIssue === "path")
      next.folder = gt`Use a folder inside the chosen one, not a path.`;
    else if (folderIssue === "characters")
      next.folder = gt`Leave out < > : " | ? * in the folder name.`;
    else if (folderIssue === "reserved")
      next.folder = gt`That name is reserved on Windows. Choose another folder name.`;
    return next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || inFlight.current) return;
    const next = validate();
    setErrors(next);
    if (next.url) return urlRef.current?.focus();
    if (next.folder) return folderRef.current?.focus();
    if (destProblem || !target) return destRef.current?.focus();
    inFlight.current = true;
    setRequestError(null);
    setCancelSent(null);
    if (retrySame && started) {
      setPending("retry");
      const result = await retryClone({
        environmentId: started.ref.environmentId,
        input: { projectId: started.ref.projectId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setRequestError(
          failureText(squashAtomCommandFailure(result), gt`Failed to retry clone`, m),
        );
      }
    } else {
      setPending("start");
      const result = await startClone({
        environmentId: target.environmentId,
        input: {
          projectId: newProjectId(),
          title: inferProjectTitleFromPath(target.destinationPath),
          createdAt: new Date().toISOString(),
          remoteUrl: target.remoteUrl,
          destinationPath: target.destinationPath,
        },
      });
      if (result._tag === "Success") {
        setStarted({
          target,
          ref: scopeProjectRef(target.environmentId, result.value.projectId),
          where,
        });
        void suggestAppAccessForRemote(target.environmentId, target.remoteUrl);
      } else if (!isAtomCommandInterrupted(result)) {
        setRequestError(failureText(squashAtomCommandFailure(result), gt`Clone failed`, m));
      }
    }
    inFlight.current = false;
    setPending(null);
  };

  const cancel = async () => {
    if (!started || cancelSent === started.ref.projectId) return;
    setCancelSent(started.ref.projectId);
    const result = await cancelClone({
      environmentId: started.ref.environmentId,
      input: { projectId: started.ref.projectId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setCancelSent(null);
      setRequestError(failureText(squashAtomCommandFailure(result), gt`Failed to cancel clone`, m));
    }
  };

  const remove = async () => {
    if (!started || pending) return;
    setPending("remove");
    const removed = await removeClonedProject(started.ref);
    setPending(null);
    if (removed) {
      setStarted(null);
      setCancelSent(null);
    }
  };

  const reset = () => {
    setStarted(null);
    setUrl("");
    setFolderOverride(null);
    setErrors({});
    setRequestError(null);
    setCancelSent(null);
  };

  const openProject = async () => {
    if (!started) return;
    try {
      await handleNewThread(started.ref);
      props.onOpened?.(started.ref);
    } catch (cause) {
      setRequestError(failureText(cause, gt`Failed to open project`, m));
    }
  };

  const name = snapshot ? projectCloneDisplayName(snapshot) : (folder.split(/[\\/]/).at(-1) ?? "");
  const shownWhere = started?.where ?? where;

  if (progress?.kind === "done") {
    return (
      <div className="s2-c03-done" data-tone="ok">
        <p className="s2-c03-done-title">
          <CircleCheckIcon className={ICON} aria-hidden />
          <span>{listed ? gt`Added ${{ name }}` : gt`Cloned ${{ name }}`}</span>
        </p>
        <p className="s2-c03-machine">{shownWhere}</p>
        <code className="s2-c03-path">{progress.snapshot.destinationPath}</code>
        {listed ? null : (
          <p className="s2-c03-notice-body">
            {gt`It shows as added once ${{ place: shownWhere }} lists it in your projects.`}
          </p>
        )}
        {requestError ? <p className="s2-c03-error">{requestError}</p> : null}
        <div className="s2-c03-actions">
          <Button type="button" size="sm" disabled={!listed} onClick={() => void openProject()}>
            <MessageSquarePlusIcon aria-hidden />
            {gt`New conversation in ${{ name }}`}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            <PlusIcon aria-hidden />
            <T>Add another</T>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="s2-c03-form" noValidate onSubmit={(event) => void submit(event)}>
      <div className="s2-c03-field">
        <Label htmlFor={`${id}-url`}>
          <T>Repository address</T>
        </Label>
        <Input
          ref={urlRef}
          id={`${id}-url`}
          name="url"
          size="sm"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          required
          readOnly={busy}
          value={url}
          placeholder="https://host/owner/name.git"
          aria-invalid={errors.url ? true : undefined}
          aria-describedby={`${id}-url-hint${errors.url ? ` ${id}-url-error` : ""}`}
          onChange={(event) => {
            setUrl(event.target.value);
            if (errors.url) setErrors((prev) => ({ ...prev, url: undefined }));
          }}
          data-action="work.clone"
        />
        <span id={`${id}-url-hint`} className="s2-c03-hint">
          <T>An https or ssh address, or owner/name</T>
        </span>
        {errors.url ? (
          <span id={`${id}-url-error`} className="s2-c03-error">
            <CircleXIcon className={ICON} aria-hidden />
            <span>{errors.url}</span>
          </span>
        ) : null}
      </div>
      {place.connected && place.canClone ? (
        <RepositoryBrowser
          key={place.environmentId}
          environmentId={place.environmentId}
          active={props.active}
          disabled={busy}
          onPick={(cloneUrl) => {
            setUrl(cloneUrl);
            setFolderOverride(null);
            setErrors({});
            urlRef.current?.focus();
          }}
        />
      ) : null}
      <div className="s2-c03-field">
        <Label htmlFor={`${id}-folder`}>
          <T>Folder name</T>
        </Label>
        <Input
          ref={folderRef}
          id={`${id}-folder`}
          name="folder"
          size="sm"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          readOnly={busy}
          value={folder}
          aria-invalid={errors.folder ? true : undefined}
          aria-describedby={`${id}-folder-hint${errors.folder ? ` ${id}-folder-error` : ""}`}
          onChange={(event) => {
            setFolderOverride(event.target.value);
            if (errors.folder) setErrors((prev) => ({ ...prev, folder: undefined }));
          }}
        />
        <span id={`${id}-folder-hint`} className="s2-c03-hint">
          {place.ghqCloneLayout
            ? gt`Taken from the repository in the ghq layout until you change it`
            : gt`Taken from the repository until you change it`}
        </span>
        {errors.folder ? (
          <span id={`${id}-folder-error`} className="s2-c03-error">
            <CircleXIcon className={ICON} aria-hidden />
            <span>{errors.folder}</span>
          </span>
        ) : null}
      </div>

      <div className="s2-c03-dest" id={`${id}-dest`}>
        <span className="s2-c03-kicker">{running ? <T>Going to</T> : <T>Goes to</T>}</span>
        <span className="s2-c03-machine">{running ? shownWhere : where}</span>
        {running && started ? (
          <code className="s2-c03-path">{started.target.destinationPath}</code>
        ) : destinationPath ? (
          <code className="s2-c03-path">{destinationPath}</code>
        ) : parent ? (
          <span className="s2-c03-hint">
            {gt`Add a repository to see the folder inside ${{ path: parent }}`}
          </span>
        ) : null}
        {running ? null : (
          <span className="s2-c03-hint">
            <T>Change the machine or folder in the folder browser.</T>
          </span>
        )}
      </div>
      {destProblem && !running ? (
        <p ref={destRef} className="s2-c03-problem" tabIndex={-1}>
          <TriangleAlertIcon className={ICON} aria-hidden />
          <span>{destProblem}</span>
        </p>
      ) : null}

      {progress?.kind === "starting" ? (
        <Notice
          tone="busy"
          icon={<Spinner aria-hidden />}
          title={gt`Starting the clone on ${{ place: shownWhere }}`}
        >
          <T>Nothing shows as added until the clone finishes.</T>
        </Notice>
      ) : null}
      {progress?.kind === "running" ? (
        <div className="s2-c03-progress" data-tone="busy">
          <p className="s2-c03-notice-title">
            <HourglassIcon className={ICON} aria-hidden />
            <span>{gt`Cloning ${{ name }} into ${{ place: shownWhere }}`}</span>
          </p>
          <span className="s2-c03-progress-label" id={`${id}-progress`}>
            {projectCloneProgressSummary(progress.snapshot, m)}
          </span>
          <progress
            className="s2-c03-bar"
            aria-labelledby={`${id}-progress`}
            max={100}
            {...(progress.snapshot.percent === null ? {} : { value: progress.snapshot.percent })}
          />
          <p className="s2-c03-notice-body">
            <T>Nothing shows as added until the clone finishes.</T>
          </p>
          <div className="s2-c03-actions">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              aria-disabled={cancelSent === progress.snapshot.projectId || undefined}
              onClick={() => void cancel()}
              data-action="work.cancel"
            >
              {cancelSent === progress.snapshot.projectId ? gt`Cancelling…` : gt`Cancel clone`}
            </Button>
          </div>
        </div>
      ) : null}
      {progress?.kind === "failed" || progress?.kind === "cancelled" ? (
        <div className="s2-c03-notice" data-tone={progress.kind === "failed" ? "bad" : "wait"}>
          <p className="s2-c03-notice-title">
            {progress.kind === "failed" ? (
              <CircleXIcon className={ICON} aria-hidden />
            ) : (
              <BanIcon className={ICON} aria-hidden />
            )}
            <span>{progress.kind === "failed" ? gt`Clone failed` : gt`Clone cancelled`}</span>
          </p>
          <p className="s2-c03-notice-body">
            {progress.kind === "failed"
              ? `${progress.snapshot.error ?? gt`The clone failed.`} `
              : ""}
            {retrySame
              ? gt`It is not added as a working project. Try again reuses the same address, machine and folder.`
              : gt`It is not added as a working project. Remove it, or change the address or folder and clone again.`}
          </p>
          <div className="s2-c03-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending === "remove"}
              onClick={() => void remove()}
            >
              {pending === "remove" ? <Spinner aria-hidden /> : null}
              <T>Remove project</T>
            </Button>
          </div>
        </div>
      ) : null}
      {requestError ? (
        <Notice
          tone="bad"
          icon={<CircleHelpIcon className={ICON} aria-hidden />}
          title={requestError}
        />
      ) : null}

      <div className="s2-c03-actions">
        <Button
          type="submit"
          size="sm"
          aria-disabled={busy || undefined}
          aria-describedby={`${id}-dest`}
          data-action="work.clone"
        >
          {busy ? <Spinner aria-hidden /> : null}
          {running || pending === "start" || pending === "retry"
            ? gt`Cloning…`
            : retrySame
              ? gt`Try again`
              : gt`Clone repository`}
        </Button>
      </div>
      <p className="sr-only" role="status">
        {progress?.kind === "running"
          ? gt`Cloning ${{ name }} on ${{ place: shownWhere }}.`
          : progress?.kind === "cancelled"
            ? gt`Clone cancelled.`
            : progress?.kind === "failed"
              ? gt`Clone failed.`
              : ""}
      </p>
    </form>
  );
}

interface CreatedProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly commitError: string | null;
  readonly name: string;
  readonly where: string;
}

function CreateProjectForm(props: {
  readonly location: FolderLocation;
  readonly onOpened?: ((projectRef: ScopedProjectRef) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { place } = props.location;
  const where = locationLabel(props.location);
  const createNew = useAtomCommand(projectEnvironment.createNew, { reportFailure: false });
  const handleNewThread = useNewThreadHandler();
  const nameRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const { newProject } = props.location;
  const { parent } = newProject;
  const unavailable = !place.connected
    ? gt`${{ place: where }} is offline. Nothing can be created there until it reconnects.`
    : !place.canAdd
      ? gt`This connection cannot add projects.`
      : place.newProjectsRoot === null
        ? gt`${{ place: where }} can't create new projects. Open or clone a folder there instead.`
        : parent === null
          ? gt`Choose a folder in the folder browser first.`
          : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating || inFlight.current || unavailable) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(gt`Name the project.`);
      nameRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setCreating(true);
    setRequestError(null);
    const result = await createNew({
      environmentId: place.environmentId,
      // Naming the folder makes the server refuse a taken name instead of numbering it, so the
      // project never lands anywhere but the path shown.
      input: {
        name: trimmed,
        ...(newProject.canChoose && parent !== null ? { parentDirectory: parent } : {}),
      },
    });
    inFlight.current = false;
    setCreating(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setRequestError(
          failureText(squashAtomCommandFailure(result), gt`Could not create the project`, m),
        );
      }
      return;
    }
    newProject.remember();
    setCreated({
      environmentId: place.environmentId,
      projectId: result.value.projectId,
      workspaceRoot: result.value.workspaceRoot,
      commitError: result.value.commitError ?? null,
      name: trimmed,
      where,
    });
  };

  if (created) {
    const ref = scopeProjectRef(created.environmentId, created.projectId);
    const openProject = async () => {
      try {
        await waitForProject(ref);
        await handleNewThread(ref);
        props.onOpened?.(ref);
      } catch (cause) {
        setRequestError(failureText(cause, gt`Failed to open project`, m));
      }
    };
    return (
      <div className="s2-c03-done" data-tone="ok">
        <p className="s2-c03-done-title">
          <CircleCheckIcon className={ICON} aria-hidden />
          <span>{gt`Created ${{ name: created.name }}`}</span>
        </p>
        <p className="s2-c03-machine">{created.where}</p>
        <code className="s2-c03-path">{created.workspaceRoot}</code>
        <p className="s2-c03-notice-body">
          <T>A local project, ready to use. It stays on this machine unless you publish it.</T>
        </p>
        {created.commitError ? (
          <Notice
            tone="wait"
            icon={<TriangleAlertIcon className={ICON} aria-hidden />}
            title={gt`Created ${{ name: created.name }} without a first commit`}
          >
            {gt`${{ error: created.commitError }} The project is still there and ready to use.`}
          </Notice>
        ) : null}
        {requestError ? <p className="s2-c03-error">{requestError}</p> : null}
        <div className="s2-c03-actions">
          <Button type="button" size="sm" onClick={() => void openProject()}>
            <MessageSquarePlusIcon aria-hidden />
            {gt`New conversation in ${{ name: created.name }}`}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setCreated(null);
              setName("");
              setRequestError(null);
            }}
          >
            <PlusIcon aria-hidden />
            <T>Add another</T>
          </Button>
        </div>
        <PublishProject created={created} />
      </div>
    );
  }

  return (
    <form className="s2-c03-form" noValidate onSubmit={(event) => void submit(event)}>
      <div className="s2-c03-field">
        <Label htmlFor={`${id}-name`}>
          <T>Project name</T>
        </Label>
        <Input
          ref={nameRef}
          id={`${id}-name`}
          name="name"
          size="sm"
          autoComplete="off"
          enterKeyHint="go"
          required
          maxLength={200}
          readOnly={creating}
          value={name}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={`${id}-name-hint${nameError ? ` ${id}-name-error` : ""}`}
          onChange={(event) => {
            setName(event.target.value);
            if (nameError) setNameError(null);
          }}
          data-action="work.create"
        />
        <span id={`${id}-name-hint`} className="s2-c03-hint">
          <T>The folder is named after it.</T>
        </span>
        {nameError ? (
          <span id={`${id}-name-error`} className="s2-c03-error">
            <CircleXIcon className={ICON} aria-hidden />
            <span>{nameError}</span>
          </span>
        ) : null}
      </div>
      <div className="s2-c03-dest" id={`${id}-dest`}>
        <span className="s2-c03-kicker">{creating ? <T>Going to</T> : <T>Goes to</T>}</span>
        <span className="s2-c03-machine">{where}</span>
        {parent !== null ? (
          <code className="s2-c03-path">
            {name.trim() ? getNewProjectPathPreview(parent, name) : parent}
          </code>
        ) : null}
        <span className="s2-c03-hint">
          {newProject.isDefault ? (
            <T>
              A local Git repository with a first commit, in this machine's new projects folder.
            </T>
          ) : (
            <T>A local Git repository with a first commit, in the folder you chose.</T>
          )}
        </span>
        {newProject.canChoose ? (
          <div className="s2-c03-actions">
            {newProject.choosing ? null : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={creating || !place.connected}
                onClick={newProject.choose}
              >
                <FolderOpenIcon aria-hidden />
                <T>Change folder</T>
              </Button>
            )}
            {newProject.isDefault ? null : (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={creating}
                onClick={newProject.useDefault}
              >
                <T>Use the default folder</T>
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {unavailable ? (
        <p className="s2-c03-problem">
          <TriangleAlertIcon className={ICON} aria-hidden />
          <span>{unavailable}</span>
        </p>
      ) : null}
      {requestError ? (
        <Notice
          tone="bad"
          icon={<CircleXIcon className={ICON} aria-hidden />}
          title={gt`Could not create the project`}
        >
          {gt`${{ error: requestError }} Nothing was added.`}
        </Notice>
      ) : null}
      <div className="s2-c03-actions">
        <Button
          type="submit"
          size="sm"
          aria-disabled={creating || unavailable !== null || undefined}
          aria-describedby={`${id}-dest`}
          data-action="work.create"
        >
          {creating ? <Spinner aria-hidden /> : null}
          {creating ? gt`Creating…` : gt`Create project`}
        </Button>
      </div>
    </form>
  );
}

type PublishAttempt =
  | { readonly kind: SourceControlProviderKind; readonly status: "busy" }
  | { readonly kind: SourceControlProviderKind; readonly status: "ok"; readonly name: string }
  | { readonly kind: SourceControlProviderKind; readonly status: "failed"; readonly error: string }
  | { readonly kind: SourceControlProviderKind; readonly status: "unknown" };

/** Publishes the project just created, on its own machine. It never creates the project again. */
function PublishProject(props: { readonly created: CreatedProject }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { created } = props;
  const { environments } = useEnvironments();
  const publishRepository = useAtomCommand(sourceControlEnvironment.publishRepository, {
    reportFailure: false,
  });
  const discovery = useEnvironmentQuery(
    sourceControlEnvironment.discovery({ environmentId: created.environmentId, input: {} }),
  );
  const offered = environments.find(
    (environment) => environment.environmentId === created.environmentId,
  )?.serverConfig?.settings.offeredSourceControlProviders;
  const targets = getNewProjectPublishTargets(discovery.data ?? null, offered);
  const [kind, setKind] = useState<SourceControlProviderKind | null>(null);
  const [attempt, setAttempt] = useState<PublishAttempt | null>(null);
  const inFlight = useRef(false);
  const target = getNewProjectPublishTarget(targets, kind ?? attempt?.kind ?? null);
  const locked = attempt?.status === "busy" || attempt?.status === "ok";
  const repository = target ? getNewProjectRepository(target, created.workspaceRoot) : null;
  const attemptedLabel = attempt ? sourceControlClients.get(attempt.kind).label : "";
  const retrySame =
    (attempt?.status === "failed" || attempt?.status === "unknown") &&
    attempt.kind === target?.definition.kind;

  const publish = async () => {
    if (!target || !repository || locked || inFlight.current) return;
    inFlight.current = true;
    const provider = target.definition.kind;
    setAttempt({ kind: provider, status: "busy" });
    const result = await publishRepository({
      environmentId: created.environmentId,
      input: { cwd: created.workspaceRoot, provider, repository, visibility: "private" },
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      setAttempt({ kind: provider, status: "ok", name: result.value.repository.nameWithOwner });
      void suggestAppAccessForRemote(created.environmentId, result.value.remoteUrl);
      return;
    }
    setAttempt(
      isAtomCommandInterrupted(result)
        ? { kind: provider, status: "unknown" }
        : {
            kind: provider,
            status: "failed",
            error: failureText(squashAtomCommandFailure(result), gt`The host refused it.`, m),
          },
    );
  };

  return (
    <div className="s2-c03-publish" role="group" aria-labelledby={`${id}-publish`}>
      <p className="s2-c03-publish-title" id={`${id}-publish`}>
        <CloudUploadIcon className={ICON} aria-hidden />
        <span>
          <T>Publish to a host</T>
        </span>
        <span className="s2-c03-optional">
          <T>Optional</T>
        </span>
      </p>
      <p className="s2-c03-hint">
        {gt`Creates a private repository and sets it as origin. It never creates another local project, and ${{ name: created.name }} stays on ${{ place: created.where }} either way.`}
      </p>
      {attempt?.status === "ok" ? (
        <Notice
          tone="ok"
          icon={<CircleCheckIcon className={ICON} aria-hidden />}
          title={gt`Published to ${{ label: attemptedLabel }}`}
        >
          {attempt.name}
        </Notice>
      ) : targets.length === 0 ? (
        <p className="s2-c03-hint">
          {discovery.isPending
            ? gt`Checking hosts on ${{ place: created.where }}…`
            : gt`No host is ready to publish to on ${{ place: created.where }}. Set one up in Source Control settings.`}
        </p>
      ) : (
        <>
          <fieldset className="s2-c03-hosts" disabled={locked}>
            <legend className="s2-c03-label">
              <T>Host</T>
            </legend>
            {targets.map((candidate) => (
              <label key={candidate.definition.kind} className="s2-c03-host">
                <input
                  type="radio"
                  name={`${id}-host`}
                  value={candidate.definition.kind}
                  checked={target?.definition.kind === candidate.definition.kind}
                  onChange={() => setKind(candidate.definition.kind)}
                />
                {sourceControlHostIcon(candidate.definition, ICON)}
                <span>{candidate.definition.label}</span>
                {candidate.owner ? (
                  <span className="s2-c03-hint">{gt`as ${{ owner: candidate.owner }}`}</span>
                ) : null}
              </label>
            ))}
          </fieldset>
          {target && repository ? (
            <p className="s2-c03-repo">
              <LockIcon className={ICON} aria-hidden />
              <span>{gt`Private · ${{ repository }} on ${{ host: target.definition.label }}`}</span>
            </p>
          ) : null}
          {attempt?.status === "busy" ? (
            <Notice
              tone="busy"
              icon={<Spinner aria-hidden />}
              title={gt`Publishing to ${{ label: attemptedLabel }}`}
            >
              {gt`${{ name: created.name }} is ready to use meanwhile.`}
            </Notice>
          ) : null}
          {attempt?.status === "failed" ? (
            <Notice
              tone="bad"
              icon={<CircleXIcon className={ICON} aria-hidden />}
              title={gt`Couldn't publish to ${{ label: attemptedLabel }}`}
            >
              {gt`${{ error: attempt.error }} ${{ name: created.name }} is still on ${{ place: created.where }} and ready to use. Nothing local was created again.`}
            </Notice>
          ) : null}
          {attempt?.status === "unknown" ? (
            <Notice
              tone="wait"
              icon={<CircleHelpIcon className={ICON} aria-hidden />}
              title={gt`No answer from ${{ label: attemptedLabel }}`}
            >
              {gt`The repository may already exist there. Check ${{ label: attemptedLabel }} before trying again. ${{ name: created.name }} is unchanged on ${{ place: created.where }}.`}
            </Notice>
          ) : null}
          <div className="s2-c03-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-disabled={locked || !target || undefined}
              onClick={() => void publish()}
              data-action="work.publish"
            >
              {attempt?.status === "busy" ? (
                <Spinner aria-hidden />
              ) : (
                <CloudUploadIcon aria-hidden />
              )}
              {attempt?.status === "busy"
                ? gt`Publishing…`
                : retrySame && target
                  ? gt`Try ${{ label: target.definition.label }} again`
                  : gt`Publish to ${{ label: target?.definition.label ?? "" }}`}
            </Button>
          </div>
        </>
      )}
      <p className="sr-only" role="status">
        {attempt?.status === "busy"
          ? gt`Publishing to ${{ label: attemptedLabel }}.`
          : attempt?.status === "ok"
            ? gt`Published to ${{ label: attemptedLabel }}.`
            : attempt?.status === "failed" || attempt?.status === "unknown"
              ? gt`Publishing to ${{ label: attemptedLabel }} didn't finish. ${{ name: created.name }} is still ready on ${{ place: created.where }}.`
              : ""}
      </p>
    </div>
  );
}
