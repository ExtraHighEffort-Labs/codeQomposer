import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { getLatestThreadForProject } from "@t3tools/client-runtime/state/thread-sort";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  inferProjectTitleFromPath,
  isWindowsPlatform,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { isAbsolutePath, resolvePastedPath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveRestoreIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderOpenIcon,
  HouseIcon,
  InfoIcon,
  LockIcon,
  RefreshCwIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
  WifiOffIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { msg, T, useGT, useMessages } from "gt-react";

import { canPickLocalFolder, pickLocalFolder } from "../environments/primary/projectFolder";
import { useAddProjectMachines } from "../hooks/useAddProjectTargets";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useClientSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { readLocalApi } from "../localApi";
import { newProjectId } from "../lib/utils";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { ProjectPicture } from "./Panorama";
import { groupPostcard } from "./sidebar/Postcard.logic";
import { FolderPlusIcon } from "lucide-react";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { parseWslUncPath, resolveProjectPickerTarget } from "../wslPaths";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import {
  type AddProjectMachine,
  type AddProjectPlace,
  browseCrumbs,
  childPath,
  defaultLocationPreview,
  defaultLocationProblem,
  defaultPlace,
  destinationKey,
  type FolderDraft,
  type FolderProblem,
  folderListingPath,
  folderProblem,
  machineOfPlace,
  placeName,
  projectsAtPath,
} from "./ProjectFolderPicker.logic";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Spinner } from "./ui/spinner";

const ICON = "size-4 shrink-0";
const WINDOWS_EXAMPLE_PATH = "C:\\code";
const HOME_EXAMPLE_PATH = "~/code";

/** Where the folder box points: the place, the typed path and, once browsed, its absolute form. */
export interface FolderLocation {
  readonly machine: AddProjectMachine;
  readonly place: AddProjectPlace;
  readonly path: string;
  readonly resolvedPath: string | null;
  readonly problem: FolderProblem | null;
  readonly newProject: NewProjectDestination;
}

/** The folder Create project makes the new one in: the machine's own, or one chosen here. */
export interface NewProjectDestination {
  /** Null while no usable folder is chosen, or when the machine cannot create projects. */
  readonly parent: string | null;
  readonly isDefault: boolean;
  /** The folder browser is open for it. */
  readonly choosing: boolean;
  readonly canChoose: boolean;
  readonly choose: () => void;
  readonly useDefault: () => void;
  /** Starts the next new project on this machine in the same folder. */
  readonly remember: () => void;
}

const NEW_PROJECT_PARENTS_KEY = "t3code:new-project-parents:v1";
const NewProjectParents = Schema.Record(Schema.String, Schema.String);
const NO_PARENTS: typeof NewProjectParents.Type = {};

export interface FolderChoice {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly projectId: EnvironmentProject["id"] | null;
}

export interface ProjectFolderPickerProps {
  readonly method?: "open" | "clone" | "create";
  readonly onMethodChange?: (method: "open" | "clone" | "create") => void;
  readonly initialEnvironmentId?: EnvironmentId | null;
  /** `open` adds or reopens the project. `choose` hands the folder to the caller, as Welcome does. */
  readonly mode?: "open" | "choose";
  readonly onOpened?: (projectRef: ScopedProjectRef) => void;
  readonly onChoose?: (choice: FolderChoice) => void;
  /** Clone and create below the folder browser, sharing its machine and folder. */
  readonly renderCreate?: (location: FolderLocation) => ReactNode;
}

function osLabel(platform: string): string | null {
  if (isWindowsPlatform(platform)) return "Windows";
  if (/^mac/i.test(platform)) return "macOS";
  if (/linux/i.test(platform)) return "Linux";
  return null;
}

function placeLabel(machine: AddProjectMachine, place: AddProjectPlace): string {
  return place === machine.host ? place.label : `${machine.host.label} · ${placeName(place)}`;
}

/** Opens a folder as a project: reopens the one registered there, or adds it once. */
function useOpenProjectFolder() {
  const m = useMessages();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const handleNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const threads = useVisibleThreadShells();
  const sortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);

  return async (input: {
    readonly environmentId: EnvironmentId;
    readonly path: string;
    readonly existing: EnvironmentProject | null;
  }): Promise<{ readonly ref: ScopedProjectRef } | { readonly error: string }> => {
    const failure = (cause: unknown, fallback: string) => ({
      error: thrownErrorMessage(cause, m) ?? fallback,
    });
    if (input.existing) {
      const existing = input.existing;
      if (existing.archivedAt != null) {
        const restored = await updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        });
        if (restored._tag === "Failure" && !isAtomCommandInterrupted(restored)) {
          return failure(squashAtomCommandFailure(restored), m(msg("Failed to unarchive project")));
        }
      }
      const ref = scopeProjectRef(existing.environmentId, existing.id);
      const latest = getLatestThreadForProject(
        threads.filter((thread) => thread.environmentId === existing.environmentId),
        existing.id,
        sortOrder,
      );
      try {
        if (latest && latest.settledOverride !== "settled") {
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(latest.environmentId, latest.id)),
          });
        } else {
          await handleNewThread(ref);
        }
      } catch (cause) {
        return failure(cause, m(msg("Failed to open project")));
      }
      return { ref };
    }
    const projectId = newProjectId();
    const created = await createProject({
      environmentId: input.environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(input.path),
        workspaceRoot: input.path,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (created._tag === "Failure") {
      return failure(squashAtomCommandFailure(created), m(msg("Failed to add project")));
    }
    const ref = scopeProjectRef(input.environmentId, projectId);
    try {
      await handleNewThread(ref);
    } catch (cause) {
      return failure(cause, m(msg("Failed to open project")));
    }
    return { ref };
  };
}

/**
 * C02 · One folder browser for typed and browsed paths. Machine, WSL distribution and folder
 * show together, and a folder already registered at that exact place reopens its project.
 */
export function ProjectFolderPicker(props: ProjectFolderPickerProps) {
  const gt = useGT();
  const id = useId();
  const mode = props.mode ?? "open";
  const method = props.method ?? "open";
  const groups = useSidebarProjectGroups();
  const available = useAddProjectMachines();
  const welcome = machineOfPlace(available, props.initialEnvironmentId ?? null)?.place;
  const machines =
    mode === "choose" ? (welcome ? [{ host: welcome, distributions: [] }] : []) : available;
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const openFolder = useOpenProjectFolder();
  const pathRef = useRef<HTMLInputElement>(null);
  const foldersRef = useRef<HTMLDivElement>(null);
  const openingRef = useRef<string | null>(null);
  const pendingDialog = useRef<{ environmentId: EnvironmentId; path: string } | null>(null);

  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const [draft, setDraft] = useState<FolderDraft | null>(null);
  const [showProblem, setShowProblem] = useState(false);
  const [parents, setParents] = useLocalStorage(
    NEW_PROJECT_PARENTS_KEY,
    NO_PARENTS,
    NewProjectParents,
  );
  const [parentChoice, setParentChoice] = useState<{
    readonly environmentId: EnvironmentId;
    readonly kind: "default" | "choosing";
  } | null>(null);
  const [picking, setPicking] = useState(false);
  const [status, setStatus] = useState<
    | { readonly kind: "opening"; readonly key: string }
    | { readonly kind: "failed"; readonly key: string; readonly text: string }
    | { readonly kind: "notice"; readonly text: string }
    | null
  >(null);

  const located =
    machineOfPlace(machines, chosenId) ??
    machineOfPlace(
      machines,
      defaultPlace(machines, props.initialEnvironmentId ?? null)?.environmentId ?? null,
    );
  const placeId = located?.place.environmentId ?? null;
  const access = useFilesystemReadAccess(placeId);
  const start = located ? defaultLocationPreview(located.place.baseDirectory, false).start : "";
  const current = draft?.environmentId === placeId ? draft : null;
  const text = current?.text ?? start;
  const trimmed = text.trim();
  const problem = located ? folderProblem(trimmed, located.place, located.machine) : null;
  const settled = useDebouncedValue(current, 200);
  const typing = current?.typed && current !== settled;
  const listedPath = located ? folderListingPath(located, typing ? settled : current) : null;
  const chosenKind = parentChoice?.environmentId === placeId ? parentChoice?.kind : null;
  const canChooseParent =
    located?.place.canChooseNewProjectFolder === true && located.place.newProjectsRoot !== null;
  const choosingParent = method === "create" && canChooseParent && chosenKind === "choosing";
  const browsing = method !== "create" || choosingParent;
  const canRead = Boolean(
    located?.place.connected && located.place.canBrowse && access.canReadFiles,
  );
  const browse = useEnvironmentQuery(
    browsing && canRead && placeId !== null && listedPath
      ? filesystemEnvironment.browse({
          environmentId: placeId,
          input: { partialPath: listedPath },
        })
      : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discard a native dialog result if the folder or its host changed while it was open.
  useEffect(() => {
    const pending = pendingDialog.current;
    if (pending && (!canRead || pending.environmentId !== placeId || pending.path !== text)) {
      pendingDialog.current = null;
    }
  }, [placeId, canRead, text]);

  if (!located || placeId === null) {
    return (
      <section className="s2-c02" data-stage2="C02">
        <p className="s2-c02-note" data-tone="wait">
          <CircleAlertIcon className={ICON} aria-hidden />
          <span>
            <T>No machine is connected. Connect one, then add a project.</T>
          </span>
        </p>
      </section>
    );
  }

  const { machine, place } = located;
  const where = placeLabel(machine, place);
  const listing = browse.data;
  const resolvedPath =
    !typing && !problem && listing ? listing.parentPath : isAbsolutePath(trimmed) ? trimmed : null;
  const openPath = resolvedPath ?? resolveProjectPathForDispatch(trimmed, null, place.platform);
  const { here: match, elsewhere } = projectsAtPath(projects, placeId, [trimmed, resolvedPath]);
  const illustrated = match
    ? groups.find((group) =>
        group.memberProjectRefs.some(
          (ref) => ref.environmentId === placeId && ref.projectId === match.id,
        ),
      )
    : null;
  const knownByPath = new Map(
    projects
      .filter((project) => project.environmentId === placeId)
      .map((project) => [destinationKey(placeId, project.workspaceRoot), project]),
  );
  const key = destinationKey(placeId, openPath);
  const opening = status?.kind === "opening";
  const reason = !place.connected
    ? gt`${{ place: where }} is ${{ status: place.statusText ?? gt`offline` }}. Your path is kept; open it when it reconnects, or choose another machine.`
    : !place.canAdd
      ? gt`Read-only access on ${{ place: where }}. This connection can't add projects.`
      : null;
  const problemText = problem ? describeProblem(problem, place, gt) : null;
  const problemShown =
    problem !== null && (showProblem || (problem.kind !== "relative" && problem.kind !== "empty"));
  const desktopPicker =
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined &&
    (place.environmentId === primaryEnvironmentId || place.desktopInstanceId !== null);
  const localPicker =
    place.environmentId === primaryEnvironmentId &&
    place.wslDistribution === null &&
    place.canAdd &&
    canPickLocalFolder();
  const systemPickerAvailable = desktopPicker || localPicker;

  const editText = (value: string) => {
    setStatus(null);
    setShowProblem(false);
    setDraft({ environmentId: placeId, text: resolvePastedPath(text, value), typed: true });
  };
  const browseTo = (path: string, environmentId: EnvironmentId = placeId) => {
    setStatus(null);
    setShowProblem(false);
    setDraft({ environmentId, text: path, typed: false });
    foldersRef.current?.focus();
  };
  const choosePlace = (environmentId: EnvironmentId) => {
    setStatus(null);
    setShowProblem(false);
    setChosenId(environmentId);
  };
  const redirect = (target: AddProjectPlace, linuxPath: string) => {
    setChosenId(target.environmentId);
    browseTo(linuxPath, target.environmentId);
    pathRef.current?.focus();
  };
  const onBrowse = async () => {
    if (!canRead || picking || pendingDialog.current !== null) return;
    if (systemPickerAvailable) {
      const token = { environmentId: placeId, path: text };
      pendingDialog.current = token;
      setPicking(true);
      setStatus(null);
      try {
        const picked = localPicker
          ? await pickLocalFolder(problem ? null : (resolvedPath ?? trimmed))
          : await pickWithDesktopDialog(problem ? null : resolvedPath);
        if (pendingDialog.current === token && picked) applySelection(picked);
      } catch {
        if (pendingDialog.current === token) {
          setStatus({
            kind: "notice",
            text: gt`Couldn't open the system picker. Type a path or choose a folder below.`,
          });
        }
      }
      pendingDialog.current = null;
      setPicking(false);
      return;
    }
    if (problem) {
      setShowProblem(true);
      pathRef.current?.focus();
      return;
    }
    browseTo(text);
  };

  const pickWithDesktopDialog = async (initialPath: string | null) => {
    const api = readLocalApi();
    if (!api) return null;
    const wslConfiguration =
      place.environmentId === primaryEnvironmentId && place.platform === "Linux"
        ? ((await window.desktopBridge?.getWslState().catch(() => null)) ?? null)
        : null;
    const targetEnvironmentId = resolveProjectPickerTarget({
      browseEnvironmentId: placeId,
      primaryEnvironmentId,
      desktopInstanceId: place.desktopInstanceId,
      wslConfiguration,
    });
    return api.dialogs.pickFolder({
      ...(initialPath ? { initialPath } : {}),
      ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
    });
  };
  const applySelection = (picked: string) => {
    const unc = parseWslUncPath(picked);
    if (!unc) {
      browseTo(picked);
      return;
    }
    const target = machines
      .flatMap((candidate) => [candidate.host, ...candidate.distributions])
      .find((candidate) => candidate.wslDistribution?.toLowerCase() === unc.distro.toLowerCase());
    if (!target) {
      setStatus({
        kind: "notice",
        text: gt`Start the matching WSL backend, then choose the folder again.`,
      });
      return;
    }
    setChosenId(target.environmentId);
    browseTo(unc.linuxPath, target.environmentId);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!browsing) return;
    if (method !== "open") {
      void onBrowse();
      return;
    }
    if (reason) return;
    if (problem) {
      setShowProblem(true);
      pathRef.current?.focus();
      return;
    }
    if (mode === "choose") {
      props.onChoose?.({ environmentId: placeId, path: openPath, projectId: match?.id ?? null });
      setStatus({ kind: "notice", text: gt`Welcome will open this folder.` });
      return;
    }
    // One activation per destination: a second press waits for the answer to the first.
    if (openingRef.current !== null) return;
    openingRef.current = key;
    setStatus({ kind: "opening", key });
    const result = await openFolder({ environmentId: placeId, path: openPath, existing: match });
    openingRef.current = null;
    if ("error" in result) {
      setStatus({ kind: "failed", key, text: result.error });
      return;
    }
    setStatus(null);
    props.onOpened?.(result.ref);
  };

  const name = match ? match.title : null;
  const submitLabel =
    mode === "choose"
      ? name
        ? gt`Use ${{ name }}`
        : gt`Use this folder`
      : match?.archivedAt != null
        ? gt`Restore and open`
        : match
          ? gt`Open existing project`
          : gt`Open folder`;
  const crumbs = listing ? browseCrumbs(listing.parentPath) : [];
  const entries = listing?.entries ?? [];
  const savedParent =
    canChooseParent && chosenKind !== "default" ? (parents[placeId] ?? null) : null;
  const newProjectParent = choosingParent
    ? problem
      ? null
      : openPath
    : (savedParent ?? place.newProjectsRoot);
  const newProject: NewProjectDestination = {
    parent: newProjectParent,
    isDefault: !choosingParent && savedParent === null,
    choosing: choosingParent,
    canChoose: canChooseParent,
    choose: () => {
      setStatus(null);
      setShowProblem(false);
      setParentChoice({ environmentId: placeId, kind: "choosing" });
      if (savedParent !== null) {
        setDraft({ environmentId: placeId, text: savedParent, typed: false });
      }
    },
    useDefault: () => setParentChoice({ environmentId: placeId, kind: "default" }),
    remember: () => {
      const others = Object.fromEntries(Object.entries(parents).filter(([id]) => id !== placeId));
      const chosen = choosingParent ? newProjectParent : savedParent;
      setParents(chosen === null ? others : { ...others, [placeId]: chosen });
      setParentChoice(null);
    },
  };
  const location: FolderLocation = {
    machine,
    place,
    path: trimmed,
    resolvedPath,
    problem,
    newProject,
  };
  const statusLine =
    status?.kind === "opening"
      ? { tone: "busy", text: gt`Opening on ${{ place: where }}…` }
      : status?.kind === "failed" && status.key === key
        ? { tone: "bad", text: gt`${{ error: status.text }} Your path is kept.` }
        : status?.kind === "notice"
          ? { tone: "wait", text: status.text }
          : null;

  return (
    <section
      className="s2-c02"
      data-stage2="C02"
      // Create with its folder browser open is laid out like Clone.
      data-method={choosingParent ? "clone" : props.method}
      data-surface={mode === "choose" ? "welcome" : "add-project"}
    >
      <form
        className="s2-c02-form"
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-labelledby={`${id}-title`}
      >
        <div className="s2-c02-pick">
          <h3 id={`${id}-title`} className={props.method ? "sr-only" : "s2-c02-h"}>
            {mode === "choose" ? (
              <T>Browse for a folder</T>
            ) : props.method ? (
              gt`Add project`
            ) : (
              <T>Open a folder</T>
            )}
          </h3>
          <div data-folder-choices="">
            {props.onMethodChange && (
              <div data-folder-tabs="" role="group" aria-label={gt`Add project`}>
                {(
                  [
                    ["open", FolderOpenIcon, gt`Open folder`],
                    ["clone", FolderGit2Icon, gt`Clone repository`],
                    ["create", FolderPlusIcon, gt`Create project`],
                  ] as const
                ).map(([value, Icon, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={method === value}
                    disabled={opening}
                    onClick={() => props.onMethodChange?.(value)}
                  >
                    <Icon aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            )}
            <fieldset className="s2-c02-set">
              <legend>
                <T>Machine</T>
              </legend>
              <div className="s2-c02-options">
                {machines.map((candidate) => {
                  const state = placeState(candidate.host, gt);
                  const selected = candidate === machine;
                  return (
                    <label
                      key={candidate.host.environmentId}
                      className="s2-c02-option"
                      data-tone={state?.tone}
                    >
                      <input
                        type="radio"
                        name={`${id}-machine`}
                        value={candidate.host.environmentId}
                        checked={selected}
                        disabled={!candidate.host.connected && !selected}
                        onChange={() => choosePlace(candidate.host.environmentId)}
                        data-action="work.browse"
                      />
                      <EnvironmentMachineIcon
                        kind={candidate.host.machine}
                        className={ICON}
                        aria-hidden
                      />
                      <span className="s2-c02-option-name">{candidate.host.label}</span>
                      <span className="s2-c02-option-meta">
                        {candidate.host.wslDistribution !== null
                          ? gt`WSL`
                          : osLabel(candidate.host.platform)}
                        {state ? (
                          <span className="s2-c02-state">
                            <state.Icon className="size-3.5" aria-hidden /> {state.text}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {machine.distributions.length > 0 ? (
              <fieldset className="s2-c02-set">
                <legend>{gt`On ${{ machine: machine.host.label }}`}</legend>
                <div className="s2-c02-options">
                  <label className="s2-c02-option">
                    <input
                      type="radio"
                      name={`${id}-where`}
                      value=""
                      checked={place === machine.host}
                      disabled={!machine.host.connected}
                      onChange={() => choosePlace(machine.host.environmentId)}
                      data-action="work.distribution"
                    />
                    <EnvironmentMachineIcon
                      kind={machine.host.machine}
                      className={ICON}
                      aria-hidden
                    />
                    <span className="s2-c02-option-name">
                      {osLabel(machine.host.platform) ?? machine.host.label}
                    </span>
                  </label>
                  {machine.distributions.map((distribution) => (
                    <label
                      key={distribution.environmentId}
                      className="s2-c02-option"
                      data-tone={distribution.connected ? undefined : "wait"}
                    >
                      <input
                        type="radio"
                        name={`${id}-where`}
                        value={distribution.environmentId}
                        checked={place === distribution}
                        disabled={!distribution.connected && place !== distribution}
                        onChange={() => choosePlace(distribution.environmentId)}
                        data-action="work.distribution"
                      />
                      <SquareTerminalIcon className={ICON} aria-hidden />
                      <span className="s2-c02-option-name">{placeName(distribution)}</span>
                      <span className="s2-c02-option-meta">
                        {gt`WSL`}
                        {distribution.connected ? null : (
                          <span className="s2-c02-state">
                            <CircleAlertIcon className="size-3.5" aria-hidden />{" "}
                            {distribution.statusText ?? gt`Not running`}
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
          </div>
          {mode === "choose" || !browsing ? null : (
            <div className="s2-c02-field">
              <Label htmlFor={`${id}-path`}>
                {method === "open"
                  ? gt`Folder on ${{ place: where }}`
                  : gt`Parent folder on ${{ place: where }}`}
              </Label>
              <div className="s2-c02-pathrow">
                <Input
                  ref={pathRef}
                  id={`${id}-path`}
                  // Change folder replaced itself with this field, so it takes the focus.
                  autoFocus={choosingParent}
                  name="path"
                  size="sm"
                  className="min-w-0 flex-1"
                  value={text}
                  placeholder={
                    isWindowsPlatform(place.platform) ? WINDOWS_EXAMPLE_PATH : HOME_EXAMPLE_PATH
                  }
                  onChange={(event) => editText(event.target.value)}
                  onBlur={() => setShowProblem(true)}
                  aria-invalid={problemShown || undefined}
                  aria-describedby={`${id}-pathhint`}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  data-action="work.openFolder"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void onBrowse()}
                  disabled={!canRead || picking || opening}
                  data-action="work.browse"
                >
                  {picking ? <Spinner aria-hidden /> : <FolderOpenIcon aria-hidden />}
                  {systemPickerAvailable ? <T>Browse</T> : <T>Show folders</T>}
                </Button>
              </div>
              <span
                id={`${id}-pathhint`}
                className="s2-c02-hint"
                data-tone={problemShown ? "bad" : undefined}
              >
                {problemShown && problemText
                  ? problemText
                  : method === "open"
                    ? gt`Folders update as you type. Press Enter to open the folder.`
                    : gt`The new project will go inside this folder.`}
              </span>
              {problemShown && problem && "redirects" in problem && problem.redirects.length > 0 ? (
                <div className="s2-c02-actions">
                  {problem.redirects.map((target) => (
                    <Button
                      key={target.environmentId}
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => redirect(target, problem.linuxPath)}
                      data-action="work.browse"
                    >
                      <SquareTerminalIcon aria-hidden />
                      {gt`Open in ${{ distribution: placeName(target) }}`}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <aside
          className="s2-c02-summary"
          aria-labelledby={`${id}-summary`}
          hidden={method !== "open"}
        >
          {props.method && (
            <ProjectPicture
              projectKey={illustrated?.projectKey ?? openPath}
              artwork={illustrated ? groupPostcard(illustrated) : null}
            />
          )}
          <h4 id={`${id}-summary`} className="s2-c02-h">
            {mode === "choose" ? <T>Folder for Welcome</T> : (match?.title ?? <T>Will open</T>)}
          </h4>
          <ol className="s2-c02-where" aria-label={gt`Location`}>
            <li>
              <EnvironmentMachineIcon kind={machine.host.machine} className={ICON} aria-hidden />
              <span>{machine.host.label}</span>
            </li>
            <li>
              <ChevronRightIcon className="s2-c02-sep" aria-hidden />
              {place.wslDistribution !== null ? (
                <SquareTerminalIcon className={ICON} aria-hidden />
              ) : null}
              <span>
                {place.wslDistribution !== null
                  ? placeName(place) || gt`WSL`
                  : (osLabel(place.platform) ?? gt`this machine`)}
              </span>
            </li>
            <li className="s2-c02-mono">
              <ChevronRightIcon className="s2-c02-sep" aria-hidden />
              <span>{resolvedPath ?? (trimmed || gt`No folder yet`)}</span>
            </li>
          </ol>
          {match ? (
            <p className="s2-c02-note" data-tone="ok">
              {match.archivedAt != null ? (
                <ArchiveRestoreIcon className={ICON} aria-hidden />
              ) : (
                <CircleCheckIcon className={ICON} aria-hidden />
              )}
              <span>
                {match.archivedAt != null
                  ? gt`${{ name: match.title }} is already a project on ${{ place: where }}. Opening restores it from the archive.`
                  : gt`${{ name: match.title }} is already a project on ${{ place: where }}. Opening goes back to it; nothing is added twice.`}
              </span>
            </p>
          ) : null}
          {elsewhere.length > 0 ? (
            <p className="s2-c02-note">
              <InfoIcon className={ICON} aria-hidden />
              <span>
                {gt`The same path on ${{
                  places: elsewhere
                    .map((environmentId) => {
                      const other = machineOfPlace(machines, environmentId);
                      return other ? placeLabel(other.machine, other.place) : environmentId;
                    })
                    .join(", "),
                }} is a separate project and stays as it is.`}
              </span>
            </p>
          ) : null}
          {reason ? (
            <p className="s2-c02-note" data-tone="wait" id={`${id}-why`}>
              <CircleAlertIcon className={ICON} aria-hidden />
              <span>{reason}</span>
            </p>
          ) : mode === "choose" && problemShown && problemText ? (
            <p className="s2-c02-note" data-tone="wait">
              <CircleAlertIcon className={ICON} aria-hidden />
              <span>{problemText}</span>
            </p>
          ) : null}
          <output className="s2-c02-status" data-tone={statusLine?.tone}>
            {statusLine ? (
              <>
                {statusLine.tone === "busy" ? (
                  <Spinner aria-hidden />
                ) : statusLine.tone === "bad" ? (
                  <TriangleAlertIcon className={ICON} aria-hidden />
                ) : (
                  <InfoIcon className={ICON} aria-hidden />
                )}
                <span>{statusLine.text}</span>
              </>
            ) : null}
          </output>
          <Button
            type="submit"
            variant={mode === "choose" ? "outline" : "default"}
            size="sm"
            disabled={opening}
            aria-disabled={reason !== null || problem !== null || undefined}
            aria-describedby={reason ? `${id}-why` : undefined}
            data-action={mode === "choose" ? "start.folder" : "work.openFolder"}
          >
            {opening ? <Spinner aria-hidden /> : null}
            {opening ? gt`Opening…` : submitLabel}
          </Button>
        </aside>

        {browsing && (
          <div className="s2-c02-browser" inert={typing}>
            {crumbs.length > 0 ? (
              <nav aria-label={gt`Folder path`} className="s2-c02-crumbs">
                <ol>
                  {crumbs.map((crumb, index) =>
                    index === crumbs.length - 1 ? (
                      <li key={crumb.path}>
                        {index > 0 ? <ChevronRightIcon className="s2-c02-sep" aria-hidden /> : null}
                        <span aria-current="location" className="s2-c02-mono">
                          {crumb.label}
                        </span>
                      </li>
                    ) : (
                      <li key={crumb.path}>
                        {index > 0 ? <ChevronRightIcon className="s2-c02-sep" aria-hidden /> : null}
                        <button
                          type="button"
                          className="s2-c02-crumb s2-c02-mono"
                          onClick={() => browseTo(crumb.path)}
                          disabled={!canRead}
                          data-action="work.browse"
                        >
                          {crumb.label}
                        </button>
                      </li>
                    ),
                  )}
                </ol>
              </nav>
            ) : null}
            <div
              ref={foldersRef}
              className="s2-c02-folders"
              role="group"
              tabIndex={-1}
              aria-label={listing ? gt`Folders in ${{ path: listing.parentPath }}` : gt`Folders`}
              aria-busy={typing || browse.isPending || undefined}
            >
              {!place.connected ? null : !access.isPending && !access.canReadFiles ? (
                <p className="s2-c02-note" data-tone="wait">
                  <LockIcon className={ICON} aria-hidden />
                  <span>{access.error ?? gt`This connection cannot browse host folders.`}</span>
                </p>
              ) : !listedPath && !problem && !typing && canRead ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => browseTo(trimmed)}
                  data-action="work.browse"
                >
                  <FolderOpenIcon aria-hidden />
                  <T>Show network folders</T>
                </Button>
              ) : browse.isPending && listing === null ? (
                <p className="s2-c02-note" data-tone="busy">
                  <Spinner aria-hidden />
                  <span>{gt`Reading folders on ${{ place: where }}…`}</span>
                </p>
              ) : browse.error && !typing ? (
                <div className="s2-c02-note" data-tone="bad" role="status">
                  <TriangleAlertIcon className={ICON} aria-hidden />
                  <span>
                    {gt`Couldn't read ${{ path: listedPath ?? trimmed }} on ${{ place: where }}: ${{ error: browse.error }} Your path is kept.`}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={browse.refresh}
                    data-action="work.browse"
                  >
                    <RefreshCwIcon aria-hidden />
                    <T>Try again</T>
                  </Button>
                </div>
              ) : listing && entries.length === 0 ? (
                <p className="s2-c02-note">
                  <FolderIcon className={ICON} aria-hidden />
                  <span>{gt`No folders inside ${{ path: listing.parentPath }}.`}</span>
                </p>
              ) : (
                <ul>
                  {entries.map((entry) => {
                    const known = knownByPath.get(destinationKey(placeId, entry.fullPath)) ?? null;
                    return (
                      <li key={entry.fullPath}>
                        <button
                          type="button"
                          className="s2-c02-entry"
                          onClick={() =>
                            browseTo(childPath(listing?.parentPath ?? trimmed, entry.name))
                          }
                          data-action="work.browse"
                        >
                          {known ? (
                            <FolderGit2Icon className={ICON} aria-hidden />
                          ) : (
                            <FolderIcon className={ICON} aria-hidden />
                          )}
                          <span className="s2-c02-entry-name">{entry.name}</span>
                          <span className="s2-c02-entry-meta">
                            {known ? gt`Project · ${{ name: known.title }}` : ""}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </form>
      {mode === "choose" || method === "create" ? null : (
        <DefaultLocation place={place} label={where} />
      )}
      {mode === "choose" || !props.renderCreate ? null : (
        <div className="s2-c02-create" hidden={method === "open"}>
          {props.renderCreate(location)}
        </div>
      )}
    </section>
  );
}

function placeState(place: AddProjectPlace, gt: ReturnType<typeof useGT>) {
  if (!place.connected) {
    return { tone: "wait", Icon: WifiOffIcon, text: place.statusText ?? gt`Offline` };
  }
  if (!place.canAdd) return { tone: "quiet", Icon: LockIcon, text: gt`Read-only` };
  return null;
}

function describeProblem(
  problem: FolderProblem,
  place: AddProjectPlace,
  gt: ReturnType<typeof useGT>,
): string {
  const here = place.wslDistribution ? placeName(place) : (osLabel(place.platform) ?? place.label);
  switch (problem.kind) {
    case "empty":
      return gt`Type a folder path, or pick a folder below.`;
    case "relative":
      return gt`Use a full path, such as ~/code.`;
    case "windows-path":
      return gt`Windows paths only work on a Windows machine. On ${{ place: here }}, use a path like ~/code.`;
    case "wsl-path":
      return gt`That is a Windows path into WSL. On ${{ place: here }}, type the Linux path, such as ${{ path: problem.linuxPath }}.`;
    case "wsl-missing":
      return gt`${{ distribution: problem.distro }} isn't set up on ${{ machine: place.label }}. Start it in WSL, then choose the folder again.`;
    case "wsl-redirect":
      return gt`This folder is inside WSL. Projects there run in that distribution.`;
    case "linux-path":
      return gt`${{ path: problem.linuxPath }} is a Linux path. Windows can't open it directly.`;
  }
}

/** Where Add project starts on this place, saved to that environment's own settings. */
function DefaultLocation({ place, label }: { place: AddProjectPlace; label: string }) {
  const gt = useGT();
  const id = useId();
  const updateSettings = useUpdateEnvironmentSettings(place.environmentId);
  const basis = `${place.environmentId}\n${place.baseDirectory}\n${place.ghqCloneLayout}`;
  const [draft, setDraft] = useState<{
    readonly basis: string;
    readonly path: string;
    readonly ghq: boolean;
  } | null>(null);
  const [saveState, setSaveState] = useState<{
    readonly basis: string;
    readonly state: "saving" | "saved" | "failed";
  } | null>(null);
  const current =
    draft?.basis === basis
      ? draft
      : { basis, path: place.baseDirectory, ghq: place.ghqCloneLayout };
  const dirty =
    current.path.trim() !== place.baseDirectory.trim() || current.ghq !== place.ghqCloneLayout;
  const problem = defaultLocationProblem(current.path, place.platform);
  const saved = defaultLocationPreview(place.baseDirectory, place.ghqCloneLayout);
  const preview = defaultLocationPreview(current.path, current.ghq);
  const shownState =
    saveState && (saveState.basis === basis || saveState.state === "saving")
      ? saveState.state
      : null;
  const edit = (patch: Partial<{ path: string; ghq: boolean }>) => {
    setSaveState(null);
    setDraft({ ...current, ...patch, basis });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || problem || !place.canSaveSettings || !place.connected) return;
    const next = { path: current.path.trim(), ghq: current.ghq };
    const savedBasis = `${place.environmentId}\n${next.path}\n${next.ghq}`;
    setSaveState({ basis: savedBasis, state: "saving" });
    updateSettings(
      { addProjectBaseDirectory: next.path, ghqCloneLayout: next.ghq },
      {
        onSaved: () => setSaveState({ basis: savedBasis, state: "saved" }),
        onFailed: () => setSaveState({ basis, state: "failed" }),
      },
    );
  };

  return (
    <details className="s2-c02-defaults">
      <summary>
        <HouseIcon className={ICON} aria-hidden />
        <span>
          {saved.home
            ? gt`Add project starts in ${{ path: saved.start }} (home folder)`
            : gt`Add project starts in ${{ path: saved.start }}`}
        </span>
      </summary>
      <form
        className="s2-c02-defaults-body"
        onSubmit={submit}
        aria-labelledby={`${id}-t`}
        noValidate
      >
        <p id={`${id}-t`} className="s2-c02-defaults-title">
          {gt`Where new projects go on ${{ place: label }}`}
        </p>
        <div className="s2-c02-field">
          <Label htmlFor={`${id}-p`}>
            <T>Starts in</T>
          </Label>
          <Input
            id={`${id}-p`}
            name="addProjectBaseDirectory"
            size="sm"
            value={current.path}
            placeholder="~/"
            onChange={(event) =>
              edit({ path: resolvePastedPath(current.path, event.target.value) })
            }
            aria-describedby={`${id}-ph ${id}-pe`}
            aria-invalid={problem ? true : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={!place.canSaveSettings}
            data-action="work.defaultPath"
          />
          <span id={`${id}-ph`} className="s2-c02-hint">
            <T>Empty means your home folder.</T>
          </span>
          <span id={`${id}-pe`} className="s2-c02-hint" data-tone="bad">
            {problem === "windows-path"
              ? gt`Windows paths only work on a Windows machine.`
              : problem === "relative"
                ? gt`Use a full path, or a folder name to start under your home folder.`
                : ""}
          </span>
        </div>
        <div className="s2-c02-check">
          <Checkbox
            id={`${id}-g`}
            checked={current.ghq}
            onCheckedChange={(checked) => edit({ ghq: checked === true })}
            disabled={!place.canSaveSettings}
            aria-describedby={`${id}-gh`}
            data-action="work.defaultPath"
          />
          <Label htmlFor={`${id}-g`}>
            <T>Clone into host folders</T>
          </Label>
          <span id={`${id}-gh`} className="s2-c02-hint">
            <T>Clones into github.com/owner/repo under that folder, the way ghq does.</T>
          </span>
        </div>
        <LocationPreviewRows
          start={preview.start}
          home={preview.home}
          clone={preview.clone}
          ghq={current.ghq}
        />
        <div className="s2-c02-actions">
          <Button
            type="submit"
            variant="outline"
            size="sm"
            aria-disabled={!dirty || problem !== null || !place.canSaveSettings || undefined}
            disabled={shownState === "saving"}
            data-action="work.defaultPath"
          >
            {gt`Save for ${{ place: label }}`}
          </Button>
          {current.path.trim() ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => edit({ path: "" })}>
              <T>Use home folder</T>
            </Button>
          ) : null}
          <output className="s2-c02-hint s2-c02-live">
            {!place.canSaveSettings
              ? gt`This connection lacks permission to change these settings.`
              : shownState === "saving"
                ? gt`Saving…`
                : shownState === "saved"
                  ? gt`Saved. Add project starts here next time.`
                  : shownState === "failed"
                    ? gt`Not saved. Your changes are kept.`
                    : dirty
                      ? gt`Not saved yet.`
                      : ""}
          </output>
        </div>
      </form>
    </details>
  );
}

function LocationPreviewRows(props: { start: string; home: boolean; clone: string; ghq: boolean }) {
  const gt = useGT();
  return (
    <dl className="s2-c02-preview" aria-label={gt`Preview`}>
      <div>
        <dt>
          <T>Add project opens in</T>
        </dt>
        <dd className="s2-c02-mono">
          {props.start}
          {props.home ? (
            <span className="s2-c02-tag">
              <T>home folder</T>
            </span>
          ) : null}
        </dd>
      </div>
      <div>
        <dt>
          <T>A clone of owner/repo goes to</T>
        </dt>
        <dd className="s2-c02-mono">
          {props.clone}
          {props.ghq ? (
            <span className="s2-c02-tag">
              <T>ghq layout</T>
            </span>
          ) : null}
        </dd>
      </div>
    </dl>
  );
}

/**
 * Settings preview of the saved defaults on each machine and WSL distribution: the blank home
 * fallback and the ghq layout read separately. Pass `environmentIds` to limit it to a scope.
 */
export function ProjectLocationPreview(props: {
  readonly environmentIds?: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const machines = useAddProjectMachines();
  const places = machines
    .flatMap((machine) =>
      [machine.host, ...machine.distributions].map((place) => ({ machine, place })),
    )
    .filter(
      ({ place }) => !props.environmentIds || props.environmentIds.includes(place.environmentId),
    );
  if (places.length === 0) return null;
  return (
    <section
      className="s2-c02 s2-c02-settings"
      data-stage2="C02"
      data-surface="settings"
      aria-label={gt`What these settings do`}
    >
      <ul className="s2-c02-places">
        {places.map(({ machine, place }) => {
          const preview = defaultLocationPreview(place.baseDirectory, place.ghqCloneLayout);
          const problem = defaultLocationProblem(place.baseDirectory, place.platform);
          return (
            <li key={place.environmentId}>
              <span className="s2-c02-place">
                {place.wslDistribution !== null ? (
                  <SquareTerminalIcon className={ICON} aria-hidden />
                ) : (
                  <EnvironmentMachineIcon kind={place.machine} className={ICON} aria-hidden />
                )}
                {placeLabel(machine, place)}
              </span>
              {problem === "windows-path" ? (
                <p className="s2-c02-hint" data-tone="bad">
                  {gt`Windows paths only work on a Windows machine.`}
                </p>
              ) : (
                <LocationPreviewRows
                  start={preview.start}
                  home={preview.home}
                  clone={preview.clone}
                  ghq={place.ghqCloneLayout}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
