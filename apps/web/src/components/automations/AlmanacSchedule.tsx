/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in AlmanacSchedule.css and parent Almanac CSS. */
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scheduledTaskDestinationRows } from "@t3tools/client-runtime/scheduled-task-destination";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { scheduledTaskPromptError } from "@t3tools/client-runtime/scheduled-task-prompt";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { scheduledTaskWorktreeBaseRef } from "@t3tools/client-runtime/scheduled-task-worktree";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  DEFAULT_RUNTIME_MODE,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskThreadMode,
  type ThreadId,
} from "@t3tools/contracts";
import { resolvePastedPath } from "@t3tools/shared/path";
import { type M, msg, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertCircle,
  Asterisk,
  CalendarDays,
  Check,
  ChevronDown,
  Clock3,
  Eye,
  FolderGit2,
  GitBranch,
  Globe,
  Info,
  MessageSquare,
  Monitor,
  Pause,
  Play,
  Shield,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  useDestinationThreadShells,
  useProjects,
  useThreadModelSelection,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { useManagedPolicy } from "../../state/managedPolicy";
import { usePaginatedBranches, useThreadSearch } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  resolveRuntimeModeOptions,
  runtimeModeConfig,
  runtimeModeOptions,
} from "../chat/runtimeModeConfig";
import {
  unbindDraftFromThread,
  weekdayShortLabel,
  type WorkspaceMode,
} from "../settings/scheduledTasksSettings.logic";
import { useScheduledTaskThreadTitle } from "../settings/ScheduledTasksSettings";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  ALMANAC_WEEKDAY_ORDER,
  buildAlmanacUpsertInput,
  buildCopyToMachineInput,
  canSwitchEnvironmentSilently,
  describeRepeats,
  describeSkippedDays,
  fixedScheduleFromDraft,
  formatTimeZoneLongLabel,
  hasAlmanacScheduleChanges,
  listIanaTimeZones,
  nextFixedTimeRuns,
  resolveEffectiveTimeZone,
  splitModelKey,
  taskToAlmanacDraft,
  toggleDraftWeekday,
  validateAlmanacScheduleDraft,
  weekdaysKey,
  type AlmanacScheduleDraft,
  type AlmanacScheduleField,
} from "./AlmanacSchedule.logic";
import type { AlmanacEditorProps, AlmanacMachine } from "./AlmanacTypes";
import "./AlmanacSchedule.css";

const MACHINE_DEFAULT_TIME_ZONE = " machine-default";
const NEW_THREAD_SENTINEL = " new-thread";
const TICKET_ART_CLASSES = ["ar-ap-tk0", "ar-ap-tk1", "ar-ap-tk2"] as const;

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: msg("New worktree"),
  root: msg("Project checkout"),
  existing_worktree: msg("Specific checkout"),
};

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: msg("Fresh thread each run"),
  continue: msg("Continue one thread"),
  fresh_session: msg("Same thread, fresh session"),
};

const INTERACTION_MODE_LABELS: Record<ProviderInteractionMode, string> = {
  default: msg("Default"),
  plan: msg("Plan"),
};

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function errorMessageOf(error: unknown, m: M): string {
  if (error instanceof Error) {
    return thrownErrorMessage(error, m) ?? error.message;
  }
  return String(error);
}

function TimeZonePicker({
  id,
  value,
  machineTimeZone,
  zoneAbbr,
  zones,
  disabled,
  invalid,
  describedBy,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  readonly machineTimeZone: string;
  readonly zoneAbbr: string;
  readonly zones: readonly string[];
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string | undefined;
  readonly onChange: (nextZone: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const effective = resolveEffectiveTimeZone(value || undefined, machineTimeZone);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const machineLabel = gt`Machine default (${{ zone: machineTimeZone }})`;
  const matches = normalizedQuery
    ? zones.filter((zone) => zone.toLocaleLowerCase().includes(normalizedQuery))
    : zones;
  const includeDefault =
    !normalizedQuery ||
    machineLabel.toLocaleLowerCase().includes(normalizedQuery) ||
    "default".includes(normalizedQuery);
  const filteredZones = includeDefault ? [MACHINE_DEFAULT_TIME_ZONE, ...matches] : matches;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  return (
    <Combobox
      items={filteredZones}
      filteredItems={filteredZones}
      filter={null}
      autoHighlight
      open={open && !disabled}
      onOpenChange={handleOpenChange}
      value={value || MACHINE_DEFAULT_TIME_ZONE}
      onValueChange={(next) => {
        if (next === MACHINE_DEFAULT_TIME_ZONE) {
          onChange("");
        } else if (typeof next === "string") {
          onChange(next);
        }
        handleOpenChange(false);
      }}
    >
      <ComboboxTrigger
        id={id}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        render={
          <button
            type="button"
            className="ap-input ap-tz-trigger"
            data-invalid={invalid ? "" : undefined}
          />
        }
      >
        <Globe size={15} aria-hidden />
        <span className="ap-tz-value">
          <b>{value ? effective : machineTimeZone}</b>
          <span className="ap-dim">{value ? zoneAbbr : gt`${{ abbr: zoneAbbr }} · default`}</span>
        </span>
        <ChevronDown size={14} aria-hidden />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="bottom">
        <ComboboxSearchInput
          aria-label={gt`Search time zones`}
          placeholder={gt`Search time zones`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>{gt`No matching time zones.`}</ComboboxEmpty>
        <ComboboxList>
          {filteredZones.map((zone, index) => (
            <ComboboxItem key={zone} index={index} value={zone}>
              {zone === MACHINE_DEFAULT_TIME_ZONE ? machineLabel : zone}
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function ThreadDestinationPicker({
  id,
  environmentId,
  projectId,
  threadId,
  threadMode,
  disabled,
  onSelect,
}: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly threadId: ThreadId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly disabled: boolean;
  readonly onSelect: (threadId: ThreadId | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const currentTitle = useScheduledTaskThreadTitle(environmentId, threadId);
  const currentLabel =
    threadId !== null
      ? currentTitle || gt`Conversation ${{ id: threadId }}`
      : threadMode === "new_thread"
        ? gt`Fresh thread each run`
        : gt`Started by the first run`;
  const shells = useDestinationThreadShells(open);
  useThreadSearch(open && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    ...(projectId
      ? { projectIdsByEnvironment: { [environmentId]: [projectId as ProjectId] } }
      : {}),
  });
  const rows: ReadonlyArray<{ readonly id: string; readonly title: string }> = [
    ...(query.trim() ? [] : [{ id: NEW_THREAD_SENTINEL, title: gt`Fresh thread each run` }]),
    ...scheduledTaskDestinationRows(shells, {
      environmentId,
      projectId,
      current: threadId === null ? null : { id: threadId, title: currentLabel },
      query,
      untitledTitle: gt`Untitled conversation`,
    }),
  ];
  const items = rows.map((row) => row.id);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  return (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open && !disabled}
      onOpenChange={handleOpenChange}
      value={threadId ?? (threadMode === "new_thread" ? NEW_THREAD_SENTINEL : null)}
      onValueChange={(value) => {
        if (value === NEW_THREAD_SENTINEL) onSelect(null);
        else if (value !== null && value !== threadId) onSelect(value as ThreadId);
        handleOpenChange(false);
      }}
    >
      <ComboboxTrigger
        id={id}
        disabled={disabled}
        render={<button type="button" className="ap-select ap-select-btn" />}
      >
        <MessageSquare size={15} aria-hidden />
        <span className="ap-sel-body">
          <small>{gt`Conversation target`}</small>
          <b dir={textDirection(currentLabel)}>{currentLabel}</b>
        </span>
        <ChevronDown size={13} aria-hidden />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="bottom">
        <ComboboxSearchInput
          aria-label={gt`Search conversations`}
          placeholder={gt`Search conversations`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>{gt`No conversations found.`}</ComboboxEmpty>
        <ComboboxList>
          {rows.map((row, index) => (
            <ComboboxItem key={row.id} index={index} value={row.id}>
              <span dir={textDirection(row.title)}>{row.title}</span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function CopyToMachinePanel({
  sourceMachine,
  destination,
  draft,
  gateScript,
  onCancel,
  onCopied,
}: {
  readonly sourceMachine: AlmanacMachine | undefined;
  readonly destination: AlmanacMachine;
  readonly draft: AlmanacScheduleDraft;
  readonly gateScript: string | null;
  readonly onCancel: () => void;
  readonly onCopied: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const projectSelectId = useId();
  const startPausedId = useId();
  const destEnvironment = useEnvironment(destination.environmentId);
  const destSettings = useEnvironmentSettings(destination.environmentId);
  const destManagedPolicy = useManagedPolicy(destination.environmentId);
  const destProviders = useAtomValue(providersIgnoringCheckedAtAtom(destination.environmentId));
  const destCanOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(destination.environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "almanac schedule copy to machine",
  });
  const allProjects = useProjects();
  const destProjects = allProjects.filter(
    (project) => project.environmentId === destination.environmentId && project.archivedAt == null,
  );
  const projectOptions =
    destProjects.length > 0
      ? destProjects.map((project) => ({
          id: project.id,
          name: project.title,
          root: project.workspaceRoot,
        }))
      : destination.projects.map((project) => ({
          id: project.id,
          name: project.name,
          root: null as string | null,
        }));

  const [destProjectId, setDestProjectId] = useState<string>(() => projectOptions[0]?.id ?? "");
  const [startPaused, setStartPaused] = useState(true);
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  const selectedDestProject =
    projectOptions.find((project) => project.id === destProjectId) ?? projectOptions[0] ?? null;
  const fullDestProject =
    selectedDestProject === null
      ? null
      : (destProjects.find((project) => project.id === selectedDestProject.id) ?? null);
  const destRefs = usePaginatedBranches({
    environmentId: destination.environmentId,
    cwd: selectedDestProject?.root ?? null,
    query: "",
  });
  const destBaseRef = scheduledTaskWorktreeBaseRef("", destRefs.refs);
  const destRefsLoading =
    selectedDestProject?.root != null && destRefs.data === null && destRefs.error === null;
  const destModel = scheduledTaskDefaultModel(
    { settings: destSettings, providers: destProviders, managedPolicy: destManagedPolicy },
    fullDestProject,
  );
  const destConnected =
    destEnvironment?.connection.phase === "connected" && destEnvironment.serverConfig !== null;
  const destOffersThreadModes =
    destEnvironment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const destOffersGateScripts =
    destEnvironment?.serverConfig?.environment.capabilities.scheduledTaskGateScripts === true;
  const schedule = fixedScheduleFromDraft(draft);

  const promptError = scheduledTaskPromptError(draft.prompt, messages);
  const blockedReason =
    !destination.canEdit || !destCanOperate
      ? gt`This connection cannot create schedules on ${{ machine: destination.name }}.`
      : !destConnected
        ? gt`Reconnect ${{ machine: destination.name }} before copying this schedule.`
        : selectedDestProject === null
          ? gt`Add a project on ${{ machine: destination.name }} before copying this schedule.`
          : destModel === null
            ? gt`No model is ready on ${{ machine: destination.name }}. Sign in to a provider there first.`
            : schedule === null
              ? gt`Fix the schedule fields above before copying.`
              : promptError !== null
                ? promptError
                : gateScript !== null && !destOffersGateScripts
                  ? gt`Update codeQomposer on ${{ machine: destination.name }} before copying a schedule that has a gate script.`
                  : null;

  const confirmCopy = async () => {
    if (
      pendingRef.current ||
      copying ||
      blockedReason !== null ||
      selectedDestProject === null ||
      destModel === null ||
      schedule === null ||
      destRefsLoading ||
      !readEnvironmentScope(destination.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const input = buildCopyToMachineInput({
      draft,
      gateScript,
      schedule,
      startPaused,
      destinationProjectId: selectedDestProject.id,
      destinationModelSelection: destModel,
      destinationWorktreeBaseRef: destBaseRef,
      destinationOffersThreadModes: destOffersThreadModes,
      destinationManagedPolicy: destManagedPolicy,
    });
    pendingRef.current = true;
    setCopying(true);
    setCopyError(null);
    const result = await upsertTask({ environmentId: destination.environmentId, input });
    setCopying(false);
    pendingRef.current = false;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setCopyError(errorMessageOf(squashAtomCommandFailure(result), messages));
      }
      return;
    }
    onCopied(destination.environmentId, result.value.task);
  };

  return (
    <section
      className="ap-copy-panel"
      role="region"
      aria-label={gt`Copy schedule to ${{ machine: destination.name }}`}
    >
      <h3>{gt`Copy schedule to ${{ machine: destination.name }}?`}</h3>
      <p>
        {gt`Schedules belong to one machine and cannot be moved automatically. Copying creates a new unbound schedule on ${{ destination: destination.name }}. ${{ source: sourceMachine?.name ?? gt`This machine` }} keeps its original until you pause or delete it.`}
      </p>
      {projectOptions.length > 0 ? (
        <div className="ap-select">
          <FolderGit2 size={15} aria-hidden />
          <span className="ap-sel-body">
            <label htmlFor={projectSelectId}>
              <small>{gt`Project on ${{ machine: destination.name }}`}</small>
            </label>
            <b>{selectedDestProject?.name ?? ""}</b>
          </span>
          <ChevronDown size={13} aria-hidden />
          <select
            id={projectSelectId}
            className="ap-select-native"
            disabled={copying}
            value={selectedDestProject?.id ?? ""}
            onChange={(event) => setDestProjectId(event.target.value)}
          >
            {projectOptions.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <label className="ap-copy-check" htmlFor={startPausedId}>
        <input
          id={startPausedId}
          type="checkbox"
          checked={startPaused}
          disabled={copying}
          onChange={(event) => setStartPaused(event.target.checked)}
        />
        <span>{gt`Start paused on ${{ machine: destination.name }} to avoid duplicate runs`}</span>
      </label>
      {blockedReason ? (
        <p className="ap-field-error" role="status">
          {blockedReason}
        </p>
      ) : null}
      {copyError ? (
        <p className="ap-field-error" role="alert">
          {copyError}
        </p>
      ) : null}
      <div className="ap-copy-actions">
        <button
          type="button"
          className="ap-btn ap-ghost ap-btn-inline"
          disabled={copying}
          onClick={onCancel}
        >
          {gt`Cancel`}
        </button>
        <button
          type="button"
          className="ap-btn ap-primary ap-btn-inline"
          disabled={copying || blockedReason !== null || destRefsLoading}
          onClick={() => void confirmCopy()}
        >
          <Check size={14} aria-hidden />
          {copying ? gt`Copying…` : gt`Create copy on ${{ machine: destination.name }}`}
        </button>
      </div>
    </section>
  );
}

export function AlmanacSchedule(props: AlmanacEditorProps) {
  const { selected, machines, now, busy, onAdvanced, onToggle, onSaved, onDraft } = props;
  const task = selected.task;
  const environmentId = selected.environmentId;
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();

  const formId = useId();
  const headingId = useId();
  const timeId = useId();
  const timeZoneId = useId();
  const promptId = useId();
  const projectId = useId();
  const machineId = useId();
  const workspaceId = useId();
  const baseBranchId = useId();
  const checkoutId = useId();
  const conversationModeId = useId();
  const conversationThreadId = useId();
  const runtimeModeId = useId();
  const interactionModeId = useId();
  const skipId = useId();

  const environment = useEnvironment(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "almanac schedule save",
  });
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const allProjects = useProjects();

  const [baseline, setBaseline] = useState<AlmanacScheduleDraft>(() => taskToAlmanacDraft(task));
  const [draft, setDraft] = useState<AlmanacScheduleDraft>(() => taskToAlmanacDraft(task));
  const [checkedFields, setCheckedFields] = useState<ReadonlySet<AlmanacScheduleField>>(
    () => new Set(),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pendingCopyMachineId, setPendingCopyMachineId] = useState<EnvironmentId | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const submissionPending = useRef(false);

  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === task.id) ?? null)
    : task;
  const editingTaskMissing =
    tasksQuery.data !== null && !tasksQuery.data.tasks.some((entry) => entry.id === task.id);
  const effectiveEnabled = liveTask?.enabled ?? task.enabled;
  const machineTimeZone =
    tasksQuery.data?.timeZone ??
    machines.find((entry) => entry.environmentId === environmentId)?.timeZone ??
    selected.timeZone;
  const sourceMachine = machines.find((entry) => entry.environmentId === environmentId);

  const envProjects = allProjects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        (project.archivedAt == null ||
          project.id === draft.projectId ||
          project.id === task.projectId),
    )
    .toSorted((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const fallbackMachineProjects = sourceMachine?.projects ?? [];
  const projectChoices =
    envProjects.length > 0
      ? envProjects.map((project) => ({
          id: project.id,
          name: project.title,
          root: project.workspaceRoot,
        }))
      : fallbackMachineProjects.map((project) => ({
          id: project.id,
          name: project.name,
          root: null as string | null,
        }));
  const selectedProjectId = draft.projectId || projectChoices[0]?.id || "";
  const selectedProject = projectChoices.find((project) => project.id === selectedProjectId);
  const fullSelectedProject =
    envProjects.find((project) => project.id === selectedProjectId) ?? null;

  const automaticBaseRef = draft.workspaceMode === "worktree" && !draft.baseRef.trim();
  const automaticBaseRefs = usePaginatedBranches({
    environmentId,
    cwd: automaticBaseRef ? (selectedProject?.root ?? null) : null,
    query: "",
  });
  const worktreeBaseRef = scheduledTaskWorktreeBaseRef(draft.baseRef, automaticBaseRefs.refs);
  const automaticBaseRefLoading =
    automaticBaseRef &&
    selectedProject?.root != null &&
    automaticBaseRefs.data === null &&
    automaticBaseRefs.error === null;

  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    fullSelectedProject?.id ?? null,
  );
  const draftSelection = draft.modelKey ? splitModelKey(draft.modelKey) : null;
  const activeSelection =
    draftSelection &&
    instanceEntries.some((entry) => entry.instanceId === draftSelection.instanceId && entry.enabled)
      ? draftSelection
      : scheduledTaskDefaultModel({ settings, providers, managedPolicy }, fullSelectedProject);
  const activeInstanceId =
    activeSelection?.instanceId ?? instanceEntries[0]?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";

  const bound = draft.threadId !== "";
  const boundModelSelection = useThreadModelSelection(
    bound ? scopeThreadRef(environmentId, draft.threadId as ThreadId) : null,
  );
  const boundByFirstRun = !bound && liveTask?.threadId != null;
  const shownSelection = bound
    ? (boundModelSelection ?? draft.baseModelSelection)
    : { instanceId: activeInstanceId, model: activeModel };
  const shownInstanceId = shownSelection?.instanceId ?? activeInstanceId;
  const shownModel = shownSelection?.model ?? "";
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shownInstanceId,
    shownModel,
  );

  const clampedRuntimeMode =
    clampManagedRuntimeMode(managedPolicy, draft.runtimeMode) ?? draft.runtimeMode;
  const runtimeOptions = resolveRuntimeModeOptions(runtimeModeOptions, managedPolicy, messages);

  const isDirty = hasAlmanacScheduleChanges(draft, baseline);
  const errors = validateAlmanacScheduleDraft(
    draft,
    {
      projectKnown: projectChoices.some((project) => project.id === selectedProjectId),
      modelKnown: activeSelection !== null,
      bound,
    },
    messages,
  );
  const errorFor = (field: AlmanacScheduleField) =>
    checkedFields.has(field) ? errors.get(field) : undefined;

  const draftWeekdaysKey = weekdaysKey(draft.weekdays);
  const draftTimeOfDay = draft.timeOfDay;
  const draftTimeZone = draft.timeZone.trim();
  const draftSkipIfRunning = draft.skipIfRunning;
  const draftScheduleKey = `${draftTimeOfDay}|${draftWeekdaysKey}|${draftTimeZone}|${draftSkipIfRunning ? "1" : "0"}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the live schedule draft to the sibling calendar and clears it on unmount
  useEffect(() => {
    const [timeOfDay = "", daysKey = "daily", timeZone = "", skipFlag = "0"] =
      draftScheduleKey.split("|");
    const parsedDays = daysKey === "daily" ? undefined : daysKey.split(",").map(Number);
    const nextSchedule = fixedScheduleFromDraft({
      title: "",
      prompt: "",
      timeOfDay,
      weekdays: new Set(parsedDays ?? [0, 1, 2, 3, 4, 5, 6]),
      timeZone,
      skipIfRunning: skipFlag === "1",
      projectId: "",
      threadId: "",
      savedThreadId: "",
      threadMode: "new_thread",
      workspaceMode: "worktree",
      baseRef: "",
      startFromOrigin: true,
      existingWorktreePath: "",
      modelKey: "",
      baseModelSelection: null,
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
    });
    onDraft(nextSchedule);
    return () => onDraft(null);
  }, [draftScheduleKey, onDraft]);

  const effectiveTimeZone = resolveEffectiveTimeZone(
    draft.timeZone.trim() || undefined,
    machineTimeZone,
  );
  const timeZones = listIanaTimeZones([
    task.schedule.type === "fixed_time" ? task.schedule.timeZone : undefined,
    machineTimeZone,
    browserTimeZone(),
  ]);
  const firstRunNumber = (selected.latest?.number ?? task.runCount) + 1;
  const previews = nextFixedTimeRuns(
    {
      timeOfDay: draft.timeOfDay,
      weekdays: draftWeekdaysKey === "daily" ? undefined : draftWeekdaysKey.split(",").map(Number),
      timeZone: draft.timeZone.trim() || undefined,
      machineTimeZone,
      fromMs: now,
      firstRunNumber,
      count: 3,
    },
    locale,
  );
  const zoneHeaderLabel = formatTimeZoneLongLabel(effectiveTimeZone, locale);
  const zoneBadge =
    previews[0]?.zoneAbbr ??
    scheduleTimeZoneLabel(effectiveTimeZone, new Date(now).toISOString()) ??
    effectiveTimeZone;

  const destinationMachine =
    pendingCopyMachineId === null
      ? null
      : (machines.find((entry) => entry.environmentId === pendingCopyMachineId) ?? null);

  if (task.schedule.type !== "fixed_time") {
    return (
      <div className="ap-sched">
        <div className="ap-sched-body">
          <div className="ap-sched-main">
            <div className="ap-banner ap-banner-info" role="status">
              <Info size={15} aria-hidden />
              <span>
                {gt`This editor is for fixed-time schedules. Open full settings to edit this task.`}
              </span>
            </div>
            <button
              type="button"
              className="ap-btn ap-primary ap-btn-inline"
              onClick={() => onAdvanced(selected)}
            >
              <SlidersHorizontal size={14} aria-hidden />
              {gt`Open settings`}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const canSave =
    canOperate &&
    selected.canEdit &&
    !saving &&
    !editingTaskMissing &&
    connected &&
    tasksQuery.data !== null &&
    !automaticBaseRefLoading;

  const controlsDisabled = saving || !canOperate || !selected.canEdit;

  const update = (change: (current: AlmanacScheduleDraft) => AlmanacScheduleDraft) => {
    setSaveError(null);
    setStatusNotice(null);
    setDraft(change);
  };

  const markChecked = (field: AlmanacScheduleField) => {
    setCheckedFields((current) => {
      if (current.has(field)) return current;
      const next = new Set(current);
      next.add(field);
      return next;
    });
  };

  const clearChecked = (field: AlmanacScheduleField) => {
    setCheckedFields((current) => {
      if (!current.has(field)) return current;
      const next = new Set(current);
      next.delete(field);
      return next;
    });
  };

  const handleSave = async () => {
    if (
      submissionPending.current ||
      !canSave ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const schedule = fixedScheduleFromDraft(draft);
    const fallbackSelection = activeSelection ?? draft.baseModelSelection;
    if (errors.size > 0 || schedule === null || fallbackSelection === null) {
      flushSync(() => {
        setCheckedFields(new Set(errors.keys()));
      });
      formRef.current
        ?.querySelector<HTMLElement>(
          "[aria-invalid='true'], [data-invalid] button, [data-invalid] input",
        )
        ?.focus();
      return;
    }
    const input = buildAlmanacUpsertInput({
      taskId: task.id,
      draft,
      schedule,
      enabled: effectiveEnabled,
      projectId: selectedProjectId as ProjectId,
      activeSelection: fallbackSelection,
      worktreeBaseRef,
      storedWorkspaceStrategy: liveTask?.workspaceStrategy ?? task.workspaceStrategy,
      hasCheckoutError: errors.has("checkout"),
      offersThreadModes,
      managedPolicy,
    });
    submissionPending.current = true;
    setSaving(true);
    setSaveError(null);
    setStatusNotice(null);
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    submissionPending.current = false;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setSaveError(errorMessageOf(squashAtomCommandFailure(result), messages));
      }
      return;
    }
    const savedTask = result.value.task;
    const savedDraft = taskToAlmanacDraft(savedTask);
    setBaseline(savedDraft);
    setDraft(savedDraft);
    setCheckedFields(new Set());
    setStatusNotice(gt`Schedule saved.`);
    onSaved(environmentId, savedTask);
  };

  const weekdayLetters = ALMANAC_WEEKDAY_ORDER.map((day) => ({
    day,
    letter: weekdayShortLabel(day, locale).slice(0, 1),
    label: weekdayShortLabel(day, locale),
  }));

  const workspaceSummary = bound
    ? gt`Conversation's workspace`
    : draft.workspaceMode === "worktree"
      ? gt`New worktree from ${{ branch: automaticBaseRefLoading ? "…" : worktreeBaseRef }}`
      : messages(WORKSPACE_MODE_LABELS[draft.workspaceMode]);

  const footMessage = saveError
    ? saveError
    : statusNotice
      ? statusNotice
      : saving
        ? gt`Saving schedule…`
        : selected.status === "running"
          ? gt`Run in progress. Your draft stays here.`
          : !effectiveEnabled
            ? gt`Schedule is paused until resumed`
            : isDirty && previews[0]
              ? gt`Changes apply from the ${{ weekday: previews[0].weekday }} run`
              : previews[0]
                ? gt`Next run ${{ weekday: previews[0].weekday }} at ${{ time: previews[0].time }} ${{ zone: previews[0].zoneAbbr }}`
                : gt`No upcoming run scheduled`;

  return (
    <div className="ap-sched">
      <div className="ap-sched-body">
        <div className="ap-sched-main">
          <div className="ap-titleblock">
            <div className="ap-eyebrow-row">
              <div className="ap-eyebrow">
                <CalendarDays size={13} aria-hidden />
                {gt`Schedule · ${{ agent: selected.agent }}`}
              </div>
              <button type="button" className="ap-text-btn" onClick={() => onAdvanced(selected)}>
                <SlidersHorizontal size={12} aria-hidden />
                {gt`All options`}
              </button>
            </div>
            <h1 id={headingId} className="ap-h1 ap-h1s">
              {task.title}
            </h1>
            <p className="ap-sub">
              {task.blockedByPolicy
                ? gt`Blocked by policy: ${{ reason: task.blockedByPolicy }}`
                : gt`${{ repeats: describeRepeats(draft.weekdays, messages, locale) }} on ${{ machine: sourceMachine?.name ?? selected.machine }} in ${{ project: selectedProject?.name ?? selected.project }}.`}
            </p>
          </div>

          {!connected ? (
            <div className="ap-banner ap-banner-warn" role="status">
              <AlertCircle size={15} aria-hidden />
              <span>
                {gt`Reconnect ${{ machine: selected.machine }} before saving. Your draft stays here.`}
              </span>
            </div>
          ) : null}
          {tasksQuery.error ? (
            <div className="ap-banner ap-banner-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              <span>{tasksQuery.error}</span>
            </div>
          ) : null}
          {editingTaskMissing ? (
            <div className="ap-banner ap-banner-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              <span>
                {gt`This scheduled task no longer exists on ${{ machine: selected.machine }}.`}
              </span>
            </div>
          ) : null}
          {connected && (!canOperate || !selected.canEdit) ? (
            <div className="ap-banner ap-banner-info" role="status">
              <Info size={15} aria-hidden />
              <span>{gt`This connection can view the schedule but cannot save changes.`}</span>
            </div>
          ) : null}
          {selected.status === "running" ? (
            <div className="ap-banner ap-banner-info" role="status">
              <Info size={15} aria-hidden />
              <span>
                {gt`This task is running now. Changes you make stay in this draft and apply to later runs once saved.`}
              </span>
            </div>
          ) : null}
          {boundByFirstRun ? (
            <div className="ap-banner ap-banner-warn" role="status">
              <Info size={15} aria-hidden />
              <span>
                {gt`A run linked this task to a conversation after this editor opened. Saving keeps that conversation.`}
              </span>
            </div>
          ) : null}
          {saveError ? (
            <div className="ap-banner ap-banner-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              <span>{saveError}</span>
            </div>
          ) : null}

          <form
            id={formId}
            ref={formRef}
            className="ap-form"
            aria-labelledby={headingId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <fieldset className="ap-form-fieldset" disabled={controlsDisabled}>
              <legend className="ap-sr-only">{gt`Schedule settings`}</legend>

              <fieldset className="ap-field">
                <legend className="ap-flabel">
                  {gt`Repeats`}
                  <span>{describeRepeats(draft.weekdays, messages, locale)}</span>
                </legend>
                <div className="ap-days" role="group" aria-label={gt`Days of week`}>
                  {ALMANAC_WEEKDAY_ORDER.map((day) => {
                    const active = draft.weekdays.has(day);
                    const label = weekdayShortLabel(day, locale);
                    return (
                      <button
                        key={day}
                        type="button"
                        className={active ? "ap-day ap-on" : "ap-day"}
                        aria-pressed={active}
                        disabled={controlsDisabled}
                        onClick={() => {
                          clearChecked("weekdays");
                          update((current) => ({
                            ...current,
                            weekdays: toggleDraftWeekday(current.weekdays, day),
                          }));
                        }}
                      >
                        {active ? <Check size={12} strokeWidth={2.6} aria-hidden /> : null}
                        {label}
                      </button>
                    );
                  })}
                </div>
                {errorFor("weekdays") ? (
                  <p className="ap-field-error" role="alert">
                    {errorFor("weekdays")}
                  </p>
                ) : null}
              </fieldset>

              <div className="ap-field ap-pair">
                <div>
                  <label htmlFor={timeId} className="ap-flabel">
                    {gt`Time`}
                  </label>
                  <div className="ap-input" data-invalid={errorFor("timeOfDay") ? "" : undefined}>
                    <Clock3 size={15} aria-hidden />
                    <input
                      id={timeId}
                      name="timeOfDay"
                      type="time"
                      className="ap-time-native"
                      value={draft.timeOfDay}
                      aria-invalid={errorFor("timeOfDay") ? true : undefined}
                      aria-describedby={errorFor("timeOfDay") ? `${timeId}-error` : undefined}
                      onChange={(event) => {
                        const timeOfDay = event.target.value;
                        clearChecked("timeOfDay");
                        update((current) => ({ ...current, timeOfDay }));
                      }}
                      onBlur={() => markChecked("timeOfDay")}
                    />
                  </div>
                  {errorFor("timeOfDay") ? (
                    <p id={`${timeId}-error`} className="ap-field-error" role="alert">
                      {errorFor("timeOfDay")}
                    </p>
                  ) : null}
                </div>

                <div>
                  <label htmlFor={timeZoneId} className="ap-flabel">
                    {gt`Time zone`}
                  </label>
                  <TimeZonePicker
                    id={timeZoneId}
                    value={draft.timeZone}
                    machineTimeZone={machineTimeZone}
                    zoneAbbr={zoneBadge}
                    zones={timeZones}
                    disabled={controlsDisabled}
                    invalid={errorFor("timeZone") !== undefined}
                    describedBy={errorFor("timeZone") ? `${timeZoneId}-error` : undefined}
                    onChange={(timeZone) => {
                      clearChecked("timeZone");
                      update((current) => ({ ...current, timeZone }));
                    }}
                  />
                  {errorFor("timeZone") ? (
                    <p id={`${timeZoneId}-error`} className="ap-field-error" role="alert">
                      {errorFor("timeZone")}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="ap-field">
                <label htmlFor={promptId} className="ap-flabel">
                  {gt`Instructions`}
                  <span>{gt`Read at the start of every run`}</span>
                </label>
                <textarea
                  id={promptId}
                  name="prompt"
                  className="ap-textarea"
                  value={draft.prompt}
                  aria-invalid={errorFor("prompt") ? true : undefined}
                  aria-describedby={errorFor("prompt") ? `${promptId}-error` : undefined}
                  onChange={(event) => {
                    const prompt = event.target.value;
                    clearChecked("prompt");
                    update((current) => ({ ...current, prompt }));
                  }}
                  onBlur={() => markChecked("prompt")}
                />
                {errorFor("prompt") ? (
                  <p id={`${promptId}-error`} className="ap-field-error" role="alert">
                    {errorFor("prompt")}
                  </p>
                ) : null}
              </div>

              <fieldset className="ap-field">
                <legend className="ap-flabel">{gt`Runs in`}</legend>
                <div className="ap-where">
                  <div
                    className="ap-select"
                    data-invalid={errorFor("project") ? "" : undefined}
                    data-disabled={controlsDisabled ? "" : undefined}
                  >
                    <FolderGit2 size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={projectId}>
                        <small>{gt`Project`}</small>
                      </label>
                      <b>{selectedProject?.name ?? gt`Choose a project`}</b>
                    </span>
                    <ChevronDown size={13} aria-hidden />
                    <select
                      id={projectId}
                      name="projectId"
                      className="ap-select-native"
                      value={selectedProject?.id ?? ""}
                      aria-invalid={errorFor("project") ? true : undefined}
                      aria-describedby={errorFor("project") ? `${projectId}-error` : undefined}
                      onChange={(event) => {
                        const nextProjectId = event.target.value;
                        clearChecked("project");
                        update((current) =>
                          nextProjectId === current.projectId
                            ? current
                            : { ...unbindDraftFromThread(current), projectId: nextProjectId },
                        );
                      }}
                    >
                      {!selectedProject ? (
                        <option value="" disabled>
                          {gt`Choose a project`}
                        </option>
                      ) : null}
                      {projectChoices.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="ap-select" data-disabled={saving ? "" : undefined}>
                    <Monitor size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={machineId}>
                        <small>{gt`Machine`}</small>
                      </label>
                      <b>{sourceMachine?.name ?? selected.machine}</b>
                    </span>
                    <ChevronDown size={13} aria-hidden />
                    <select
                      id={machineId}
                      name="environmentId"
                      className="ap-select-native"
                      disabled={saving || machines.length <= 1}
                      value={environmentId}
                      onChange={(event) => {
                        const nextId = event.target.value as EnvironmentId;
                        if (canSwitchEnvironmentSilently(environmentId, nextId)) {
                          setPendingCopyMachineId(null);
                          return;
                        }
                        setPendingCopyMachineId(nextId);
                      }}
                    >
                      {machines.map((machine) => (
                        <option key={machine.environmentId} value={machine.environmentId}>
                          {machine.environmentId === environmentId
                            ? machine.name
                            : gt`${{ machine: machine.name }} (copy as new)`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    className="ap-select ap-select-hosted"
                    data-invalid={errorFor("model") ? "" : undefined}
                    data-disabled={controlsDisabled || bound || !connected ? "" : undefined}
                  >
                    <span className="ap-hosted-label">
                      <small>{bound ? gt`Agent (from conversation)` : gt`Agent`}</small>
                    </span>
                    <div className="ap-select-picker">
                      {instanceEntries.length > 0 ? (
                        <ProviderModelPicker
                          environmentId={environmentId}
                          workspaceCwd={selectedProject?.root ?? null}
                          disabled={controlsDisabled || bound || !connected}
                          activeInstanceId={shownInstanceId}
                          model={shownModel}
                          lockedProvider={null}
                          instanceEntries={instanceEntries}
                          modelOptionsByInstance={modelOptionsByInstance}
                          isComposerOwned={false}
                          triggerAriaLabel={gt`Agent and model`}
                          onInstanceModelChange={(instanceId, model) => {
                            clearChecked("model");
                            update((current) => ({
                              ...current,
                              modelKey: `${instanceId}:${model}`,
                            }));
                          }}
                        />
                      ) : (
                        <span className="ap-select-fallback">
                          <span className="ap-claude">
                            <Asterisk size={15} strokeWidth={2.2} aria-hidden />
                          </span>
                          <b>{selected.agent}</b>
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="ap-select"
                    data-disabled={
                      controlsDisabled || (bound && !errors.has("checkout")) ? "" : undefined
                    }
                  >
                    <GitBranch size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={workspaceId}>
                        <small>{gt`Workspace`}</small>
                      </label>
                      <b>{workspaceSummary}</b>
                    </span>
                    {!bound || errors.has("checkout") ? (
                      <ChevronDown size={13} aria-hidden />
                    ) : null}
                    {!bound || errors.has("checkout") ? (
                      <select
                        id={workspaceId}
                        name="workspaceMode"
                        className="ap-select-native"
                        value={draft.workspaceMode}
                        onChange={(event) => {
                          const workspaceMode = event.target.value as WorkspaceMode;
                          clearChecked("checkout");
                          update((current) => ({ ...current, workspaceMode }));
                        }}
                      >
                        {(Object.keys(WORKSPACE_MODE_LABELS) as WorkspaceMode[]).map((mode) => (
                          <option key={mode} value={mode}>
                            {messages(WORKSPACE_MODE_LABELS[mode])}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>

                  <div
                    className="ap-select"
                    data-disabled={controlsDisabled || !connected ? "" : undefined}
                  >
                    <MessageSquare size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={conversationModeId}>
                        <small>{gt`Conversation`}</small>
                      </label>
                      <b>{messages(THREAD_MODE_LABELS[draft.threadMode])}</b>
                    </span>
                    {offersThreadModes ? <ChevronDown size={13} aria-hidden /> : null}
                    {offersThreadModes ? (
                      <select
                        id={conversationModeId}
                        name="threadMode"
                        className="ap-select-native"
                        disabled={controlsDisabled || !connected}
                        value={draft.threadMode}
                        onChange={(event) => {
                          const threadMode = event.target.value as ScheduledTaskThreadMode;
                          update((current) => ({
                            ...(threadMode === "new_thread"
                              ? unbindDraftFromThread(current)
                              : current),
                            threadMode,
                          }));
                        }}
                      >
                        {(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).map(
                          (mode) => (
                            <option key={mode} value={mode}>
                              {messages(THREAD_MODE_LABELS[mode])}
                            </option>
                          ),
                        )}
                      </select>
                    ) : null}
                  </div>

                  {!bound && draft.workspaceMode === "worktree" ? (
                    <div
                      className="ap-select ap-select-hosted"
                      data-disabled={
                        controlsDisabled || !connected || !selectedProject?.root ? "" : undefined
                      }
                    >
                      <span className="ap-hosted-label">
                        <label htmlFor={baseBranchId}>
                          <small>
                            {draft.startFromOrigin
                              ? gt`Base branch · from origin`
                              : gt`Base branch · local`}
                          </small>
                        </label>
                      </span>
                      <div className="ap-select-picker">
                        <WorktreeBaseBranchPicker
                          key={`${environmentId}:${selectedProjectId}`}
                          id={baseBranchId}
                          environmentId={environmentId}
                          cwd={selectedProject?.root ?? null}
                          value={automaticBaseRefLoading ? "" : worktreeBaseRef}
                          onValueChange={(baseRef) =>
                            update((current) => ({ ...current, baseRef }))
                          }
                          startFromOrigin={draft.startFromOrigin}
                          onStartFromOriginChange={(startFromOrigin) =>
                            update((current) => ({ ...current, startFromOrigin }))
                          }
                          disabled={controlsDisabled || !connected}
                        />
                      </div>
                    </div>
                  ) : (!bound || errors.has("checkout")) &&
                    draft.workspaceMode === "existing_worktree" ? (
                    <div className="ap-select" data-invalid={errorFor("checkout") ? "" : undefined}>
                      <GitBranch size={15} aria-hidden />
                      <span className="ap-sel-body">
                        <label htmlFor={checkoutId}>
                          <small>{gt`Checkout path`}</small>
                        </label>
                        <input
                          id={checkoutId}
                          name="existingWorktreePath"
                          type="text"
                          className="ap-select-text-input"
                          placeholder="/path/to/checkout"
                          value={draft.existingWorktreePath}
                          aria-invalid={errorFor("checkout") ? true : undefined}
                          onChange={(event) => {
                            const value = event.target.value;
                            clearChecked("checkout");
                            update((current) => ({
                              ...current,
                              existingWorktreePath: resolvePastedPath(
                                current.existingWorktreePath,
                                value,
                              ),
                            }));
                          }}
                          onBlur={() => markChecked("checkout")}
                        />
                      </span>
                    </div>
                  ) : null}
                </div>

                {draft.threadMode !== "new_thread" || !offersThreadModes ? (
                  <div className="ap-thread-subrow">
                    <ThreadDestinationPicker
                      id={conversationThreadId}
                      environmentId={environmentId}
                      projectId={selectedProjectId}
                      threadId={bound ? (draft.threadId as ThreadId) : null}
                      threadMode={draft.threadMode}
                      disabled={controlsDisabled || !connected}
                      onSelect={(threadId) =>
                        update((current) =>
                          threadId === null
                            ? { ...unbindDraftFromThread(current), threadMode: "new_thread" }
                            : {
                                ...current,
                                threadId,
                                projectId: selectedProjectId,
                                threadMode:
                                  current.threadMode === "new_thread"
                                    ? "continue"
                                    : current.threadMode,
                              },
                        )
                      }
                    />
                  </div>
                ) : null}

                <div className="ap-exec-row">
                  <div
                    className="ap-select"
                    data-disabled={controlsDisabled || bound ? "" : undefined}
                  >
                    <Shield size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={runtimeModeId}>
                        <small>
                          {bound ? gt`Permissions (from conversation)` : gt`Permissions`}
                        </small>
                      </label>
                      <b>{messages(runtimeModeConfig[clampedRuntimeMode].label)}</b>
                    </span>
                    {!bound ? <ChevronDown size={13} aria-hidden /> : null}
                    {!bound ? (
                      <select
                        id={runtimeModeId}
                        name="runtimeMode"
                        className="ap-select-native"
                        value={clampedRuntimeMode}
                        onChange={(event) => {
                          const runtimeMode = event.target.value as RuntimeMode;
                          update((current) => ({ ...current, runtimeMode }));
                        }}
                      >
                        {runtimeOptions.map((option) => (
                          <option
                            key={option.mode}
                            value={option.mode}
                            disabled={option.disabledReason !== undefined}
                          >
                            {option.disabledReason
                              ? `${option.label}: ${option.disabledReason}`
                              : option.label}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>

                  <div className="ap-select" data-disabled={controlsDisabled ? "" : undefined}>
                    <SlidersHorizontal size={15} aria-hidden />
                    <span className="ap-sel-body">
                      <label htmlFor={interactionModeId}>
                        <small>{gt`Run mode`}</small>
                      </label>
                      <b>{messages(INTERACTION_MODE_LABELS[draft.interactionMode])}</b>
                    </span>
                    <ChevronDown size={13} aria-hidden />
                    <select
                      id={interactionModeId}
                      name="interactionMode"
                      className="ap-select-native"
                      value={draft.interactionMode}
                      onChange={(event) => {
                        const interactionMode = event.target.value as ProviderInteractionMode;
                        update((current) => ({ ...current, interactionMode }));
                      }}
                    >
                      {(Object.keys(INTERACTION_MODE_LABELS) as ProviderInteractionMode[]).map(
                        (mode) => (
                          <option key={mode} value={mode}>
                            {messages(INTERACTION_MODE_LABELS[mode])}
                          </option>
                        ),
                      )}
                    </select>
                  </div>
                </div>

                {errorFor("project") ? (
                  <p id={`${projectId}-error`} className="ap-field-error" role="alert">
                    {errorFor("project")}
                  </p>
                ) : null}
                {errorFor("model") ? (
                  <p className="ap-field-error" role="alert">
                    {errorFor("model")}
                  </p>
                ) : null}
                {errorFor("checkout") ? (
                  <p className="ap-field-error" role="alert">
                    {errorFor("checkout")}
                  </p>
                ) : null}
                {bound ? (
                  <p className="ap-helper">
                    {gt`Runs reuse this conversation's workspace, model and permissions. Deleting the conversation also deletes this task.`}
                  </p>
                ) : null}

                {destinationMachine ? (
                  <CopyToMachinePanel
                    key={destinationMachine.environmentId}
                    sourceMachine={sourceMachine}
                    destination={destinationMachine}
                    draft={draft}
                    gateScript={task.gateScript ?? null}
                    onCancel={() => setPendingCopyMachineId(null)}
                    onCopied={(destEnvId, copiedTask) => {
                      setPendingCopyMachineId(null);
                      setStatusNotice(
                        gt`Copied as a new schedule on ${{ machine: destinationMachine.name }}. Original stays on ${{ source: sourceMachine?.name ?? selected.machine }}.`,
                      );
                      onSaved(destEnvId, copiedTask);
                    }}
                  />
                ) : null}
              </fieldset>

              <label
                className="ap-toggle"
                htmlFor={skipId}
                data-disabled={controlsDisabled ? "" : undefined}
              >
                <input
                  id={skipId}
                  name="skipIfRunning"
                  type="checkbox"
                  role="switch"
                  className="ap-switch-input"
                  checked={draft.skipIfRunning}
                  disabled={controlsDisabled}
                  onChange={(event) => {
                    const skipIfRunning = event.target.checked;
                    update((current) => ({ ...current, skipIfRunning }));
                  }}
                />
                <span
                  className={draft.skipIfRunning ? "ap-switch ap-son" : "ap-switch"}
                  aria-hidden
                >
                  <i />
                </span>
                <span className="ap-toggle-copy">
                  <b>{gt`Skip a run if the last one is still going`}</b>
                  <small>
                    {gt`Prevents two ${{ title: task.title }} runs from overlapping on ${{ machine: sourceMachine?.name ?? selected.machine }}`}
                  </small>
                </span>
              </label>
            </fieldset>
          </form>
        </div>

        <aside className="ap-tickets" aria-label={gt`Next three runs`}>
          <div className="ap-cardhead">
            <h2 className="ap-h3">{gt`Next three runs`}</h2>
            <span className="ap-grow" />
            <span className="ap-small">{zoneHeaderLabel}</span>
          </div>

          {previews.length > 0 ? (
            previews.map((run, index) => (
              <div
                key={run.iso}
                className={`ap-ticket${index === 0 ? " ap-first" : ""}${effectiveEnabled ? "" : " ap-ticket-paused"}`}
              >
                <span
                  className={`ap-pic ap-tkart ${TICKET_ART_CLASSES[index] ?? "ar-ap-tk2"}`}
                  aria-hidden
                />
                <span className="ap-perf" aria-hidden />
                <div className="ap-tkbody">
                  <div className="ap-tkwd">
                    <span>{run.weekday}</span>
                    {index === 0 ? <em>{effectiveEnabled ? gt`Next` : gt`Paused`}</em> : null}
                  </div>
                  <div className="ap-tkdate">
                    <b>{run.day}</b>
                    <span>
                      {run.month}
                      <br />
                      {run.year}
                    </span>
                  </div>
                  {run.dstAdjustment === "spring_forward" ? (
                    <div className="ap-tkdst-note">
                      {gt`DST shift from ${{ requested: run.requestedTime }} (${{ zone: run.zoneAbbr }})`}
                    </div>
                  ) : run.dstAdjustment === "fall_back" ? (
                    <div className="ap-tkdst-note">
                      {gt`DST repeat · runs once (${{ zone: run.zoneAbbr }})`}
                    </div>
                  ) : previews[0] && run.zoneAbbr !== previews[0].zoneAbbr ? (
                    <div className="ap-tkdst-note">
                      {gt`Zone shifts to ${{ zone: run.zoneAbbr }}`}
                    </div>
                  ) : null}
                  <div className="ap-tkmeta">
                    <Clock3 size={12} aria-hidden />
                    {run.time}
                    <span>·</span>
                    {sourceMachine?.name ?? selected.machine}
                  </div>
                  <div className="ap-tkno">{gt`Run #${{ number: run.number }}`}</div>
                </div>
              </div>
            ))
          ) : (
            <div className="ap-empty-tickets">
              {gt`Pick a valid time, days and IANA time zone to preview the next three runs.`}
            </div>
          )}

          <div className="ap-weekline">
            {weekdayLetters.map(({ day, letter, label }) => (
              <span
                key={day}
                className={draft.weekdays.has(day) ? "ap-wk" : "ap-we"}
                aria-label={
                  draft.weekdays.has(day)
                    ? gt`${{ day: label }}: scheduled`
                    : gt`${{ day: label }}: skipped`
                }
              >
                {letter}
              </span>
            ))}
            <small>{describeSkippedDays(draft.weekdays, messages, locale)}</small>
          </div>

          {previewOpen ? (
            <section className="ap-preview-card" aria-label={gt`Dry-run preview`}>
              <div className="ap-preview-head">
                <b>{gt`Preview run`}</b>
                <span className="ap-preview-badge">{gt`No dispatch`}</span>
                <button
                  type="button"
                  className="ap-text-btn"
                  aria-label={gt`Close preview`}
                  onClick={() => setPreviewOpen(false)}
                >
                  <X size={13} aria-hidden />
                </button>
              </div>
              <dl className="ap-preview-facts">
                <div>
                  <dt>{gt`When`}</dt>
                  <dd>
                    {previews[0]
                      ? `${previews[0].weekday}, ${previews[0].month} ${previews[0].day} · ${previews[0].time} ${previews[0].zoneAbbr}`
                      : gt`Invalid schedule`}
                  </dd>
                </div>
                <div>
                  <dt>{gt`Time zone`}</dt>
                  <dd>{effectiveTimeZone}</dd>
                </div>
                <div>
                  <dt>{gt`UTC instant`}</dt>
                  <dd>{previews[0]?.iso ?? gt`None`}</dd>
                </div>
                <div>
                  <dt>{gt`Where`}</dt>
                  <dd>{`${sourceMachine?.name ?? selected.machine} · ${selectedProject?.name ?? selected.project}`}</dd>
                </div>
                <div>
                  <dt>{gt`Workspace`}</dt>
                  <dd>{workspaceSummary}</dd>
                </div>
                <div>
                  <dt>{gt`Conversation`}</dt>
                  <dd>{messages(THREAD_MODE_LABELS[draft.threadMode])}</dd>
                </div>
                <div>
                  <dt>{gt`Permissions`}</dt>
                  <dd>
                    {bound
                      ? gt`From conversation`
                      : messages(runtimeModeConfig[clampedRuntimeMode].label)}
                  </dd>
                </div>
                <div>
                  <dt>{gt`Run mode`}</dt>
                  <dd>{messages(INTERACTION_MODE_LABELS[draft.interactionMode])}</dd>
                </div>
                <div>
                  <dt>{gt`Overlap`}</dt>
                  <dd>{draft.skipIfRunning ? gt`Skip if running` : gt`Allow overlap`}</dd>
                </div>
              </dl>
              <p className="ap-preview-prompt">
                {draft.prompt.trim() || gt`(Empty instructions, save blocked)`}
              </p>
            </section>
          ) : null}
        </aside>
      </div>

      <footer className="ap-foot">
        <button
          type="button"
          className="ap-btn ap-ghost"
          disabled={!canOperate || !selected.canEdit || busy || saving}
          onClick={() => onToggle(selected)}
        >
          {effectiveEnabled ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
          {effectiveEnabled ? gt`Pause schedule` : gt`Resume schedule`}
        </button>
        <span
          className={`ap-small ap-footnote${saveError ? " ap-foot-error" : ""}`}
          role="status"
          aria-live="polite"
        >
          <Info size={13} aria-hidden />
          {footMessage}
        </span>
        <span className="ap-grow" />
        <button
          type="button"
          className="ap-btn ap-ghost"
          aria-expanded={previewOpen}
          onClick={() => setPreviewOpen((open) => !open)}
        >
          <Eye size={15} aria-hidden />
          {previewOpen ? gt`Hide preview` : gt`Preview run`}
        </button>
        <button type="submit" form={formId} className="ap-btn ap-primary" disabled={!canSave}>
          <Check size={15} aria-hidden />
          {saving ? gt`Saving…` : gt`Save schedule`}
        </button>
      </footer>
    </div>
  );
}
