import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { isServerConfigPending } from "@t3tools/client-runtime/state/shared-settings";
import { scheduledTaskDestinationRows } from "@t3tools/client-runtime/scheduled-task-destination";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AsyncResult } from "effect/reactivity";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  InboxIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ChangeEvent, Fragment, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  EnvironmentId,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskThreadMode,
  ScheduledTaskSendMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskWebhookDeliverySummary,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
  cannotInheritWebhookSettings,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import {
  nextLocalHour,
  scheduleTimeZoneLabel,
} from "@t3tools/client-runtime/scheduled-task-time-zone";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { SCHEDULED_TASK_TEMPLATES } from "@t3tools/client-runtime/scheduled-task-templates";
import { scheduledTaskWorktreeBaseRef } from "@t3tools/client-runtime/scheduled-task-worktree";
import {
  SCHEDULED_TASK_SEND_MODE_COPY,
  SCHEDULED_TASK_SEND_MODES,
} from "@t3tools/client-runtime/scheduled-task-send-mode";
import {
  DEFAULT_RUNTIME_MODE,
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ProviderInstanceId,
  reportedScheduledRunStatus,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  atomCommandFailureMessage,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg, T, useGT, useLocale, useMessages, Var, plural, part } from "gt-react";

import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { usePrimaryCloudLinkState } from "../../cloud/cloudLinkState";
import { requestConfirmDialog } from "../../confirmDialog";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ScheduledRelativeLabel } from "./ScheduledRelativeLabel";
import { listIanaTimeZones } from "../automations/AlmanacSchedule.logic";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  useDestinationThreadShells,
  useProjects,
  useQuietThreadShellSelector,
  useThreadModelSelection,
} from "../../state/entities";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { useLinkedThreadOpen } from "../../state/linkedThreadView";
import { useThreadTitle } from "../../state/threadTitles";
import { threadReferenceRef } from "@t3tools/client-runtime/thread-origin";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { usePaginatedBranches, useThreadSearch } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  type OrchestrationV2ThreadReference,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolvePastedPath } from "@t3tools/shared/path";
import { markdownProseDirection, textDirection } from "~/textDirection";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ManagedNotice } from "../ManagedPolicy";
import { readEnvironmentScope } from "~/state/session";
import { useSettingsScope } from "./SettingsScopeContext";
import { useEnvironmentTransportLabel } from "./EnvironmentRow";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import {
  WEBHOOK_SIGNATURE_DEFAULTS,
  changeDraftProject,
  isAdvancedTaskField,
  scheduledTaskDraftErrors,
  scheduledTaskExampleDraft,
  toDateTimeLocalValue,
  webhookDeliveryLabel,
  defaultScheduledTaskProjectId,
  matchesScheduledTaskScope,
  scheduleFromDraft,
  scheduleLabel,
  weekdayShortLabel,
  taskToDraft,
  unbindDraftFromThread,
  type DraftState,
  type ScheduleMode,
  type TaskDraftField,
  type WorkspaceMode,
} from "./scheduledTasksSettings.logic";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { Skeleton } from "../ui/skeleton";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { resolveRuntimeModeOption } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useSearchableSetting } from "./settingsSearch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: msg("A new worktree"),
  root: msg("The project checkout"),
  existing_worktree: msg("A specific checkout"),
};

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  title: "",
  prompt: "",
  enabled: true,
  scheduleMode: "fixed",
  intervalMinutes: "15",
  timeOfDay: "09:00",
  runAt: "",
  savedRunAt: "",
  weekdays: new Set([1, 2, 3, 4, 5]),
  projectId: "",
  threadId: "",
  savedThreadId: "",
  threadMode: "new_thread",
  sendMode: "queue",
  workspaceMode: "worktree",
  baseRef: "",
  startFromOrigin: true,
  existingWorktreePath: "",
  modelSelection: null,
  runtimeMode: DEFAULT_RUNTIME_MODE,
  interactionMode: "default",
  gateScript: "",
  signatureEnabled: false,
  ...WEBHOOK_SIGNATURE_DEFAULTS,
  signatureSecret: "",
  maxDeliveryAgeMinutes: "",
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
};

interface FieldControl {
  readonly id: string;
  readonly "aria-describedby": string | undefined;
  readonly "aria-invalid": true | undefined;
}

/** The label above, the help under, and under that what is wrong once it has been checked. */
function Field({
  id,
  label,
  help,
  error,
  children,
}: {
  id: string;
  label: string;
  help?: ReactNode;
  error?: string | undefined;
  children: (control: FieldControl) => ReactNode;
}) {
  const describedBy = [
    ...(help ? [`${id}-help`] : []),
    ...(error === undefined ? [] : [`${id}-error`]),
  ].join(" ");
  return (
    <div className="mh-set-tools-field" data-invalid={error === undefined ? undefined : ""}>
      <label className="mh-set-tools-label" htmlFor={id}>
        {label}
      </label>
      {children({
        id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error === undefined ? undefined : true,
      })}
      {help ? (
        <p id={`${id}-help`} className="mh-set-tools-help">
          {help}
        </p>
      ) : null}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="mh-set-tools-error">
          {error}
        </p>
      )}
    </div>
  );
}

function SwitchField({
  id,
  label,
  help,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  help: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="mh-set-tools-switch">
      <div>
        <label className="mh-set-tools-label" htmlFor={id}>
          {label}
        </label>
        <p id={`${id}-help`} className="mh-set-tools-help">
          {help}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mh-set-tools-form-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function WebhookFilters({
  filters,
  errorFor,
  onChange,
  onEdit,
  onLeave,
}: {
  filters: ReadonlyArray<WebhookFilterDraft>;
  errorFor: (field: TaskDraftField) => string | undefined;
  onChange: (filters: ReadonlyArray<WebhookFilterDraft>) => void;
  onEdit: (field: TaskDraftField) => void;
  onLeave: (field: TaskDraftField) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const update = (index: number, patch: Partial<WebhookFilterDraft>) =>
    onChange(filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)));
  const tooMany = errorFor("filters");
  return (
    <div className="mh-set-tools-filters">
      <div>
        <h4 className="mh-set-tools-label">
          <T>Filters</T>
        </h4>
        <p className="mh-set-tools-help">
          <T>A request runs the task only when every filter matches.</T>
        </p>
      </div>
      {filters.map((filter, index) => {
        const path = `filterPath:${filter.id}` as const;
        const value = `filterValue:${filter.id}` as const;
        const number = index + 1;
        return (
          <div
            key={filter.id}
            role="group"
            aria-label={gt`Filter ${{ number }}`}
            className="mh-set-tools-filter"
          >
            <Field
              id={`scheduled-task-${filter.id}-path`}
              label={gt({ context: "where in a web request to look, such as body.action" })`Path`}
              error={errorFor(path)}
            >
              {(control) => (
                <div className="mh-set-tools-inline">
                  <Input
                    {...control}
                    font="mono"
                    aria-label={gt`Filter ${{ number }} path`}
                    placeholder="body.action"
                    value={filter.path}
                    onChange={(event) => {
                      onEdit(path);
                      update(index, { path: event.target.value });
                    }}
                    onBlur={() => onLeave(path)}
                  />
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label={gt`Remove filter ${{ number }}`}
                    onClick={() => onChange(removeWebhookFilterDraft(filters, filter.id))}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              )}
            </Field>
            <div className="mh-set-tools-pair">
              <Field
                id={`scheduled-task-${filter.id}-op`}
                label={gt({ context: "how a filter compares a value" })`Test`}
              >
                {(control) => (
                  <Select
                    value={filter.op}
                    onValueChange={(op) => {
                      const known = WEBHOOK_FILTER_OPS.find((option) => option.op === op);
                      if (!known) return;
                      onEdit(value);
                      update(index, { op: known.op });
                    }}
                  >
                    <SelectTrigger {...control} aria-label={gt`Filter ${{ number }} test`}>
                      <SelectValue>
                        {messages(
                          WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label,
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {WEBHOOK_FILTER_OPS.map((option) => (
                        <SelectItem key={option.op} value={option.op}>
                          {messages(option.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
              </Field>
              {filter.op === "exists" ? null : (
                <Field
                  id={`scheduled-task-${filter.id}-value`}
                  label={
                    filter.op === "in"
                      ? gt({ context: "compared by a filter" })`Values`
                      : gt({ context: "compared by a filter" })`Value`
                  }
                  help={
                    filter.op === "in"
                      ? gt`Separate values with commas. A value cannot contain one.`
                      : undefined
                  }
                  error={errorFor(value)}
                >
                  {(control) => (
                    <Input
                      {...control}
                      aria-label={gt`Filter ${{ number }} value`}
                      // oxlint-disable-next-line t3code/no-untranslated-copy -- webhook action values, matched literally
                      placeholder={filter.op === "in" ? "opened, reopened" : "opened"}
                      value={filter.value}
                      onChange={(event) => {
                        onEdit(value);
                        update(index, { value: event.target.value });
                      }}
                      onBlur={() => onLeave(value)}
                    />
                  )}
                </Field>
              )}
            </div>
          </div>
        );
      })}
      {tooMany === undefined ? null : <p className="mh-set-tools-error">{tooMany}</p>}
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={filters.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => onChange([...filters, emptyWebhookFilterDraft()])}
        >
          <PlusIcon aria-hidden />
          <T>Add filter</T>
        </Button>
      </div>
    </div>
  );
}

export function ScheduledTasksSettings(target: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly taskId?: ScheduledTaskId | undefined;
}) {
  const setting = useSearchableSetting();
  const { scope, environments, connectedEnvironments, environment } = useSettingsScope();
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
    template?: Partial<DraftState>;
  } | null>(null);
  const openForEdit = (environmentId: EnvironmentId, task: ScheduledTask) => {
    setEditor({ environmentId, task });
  };
  const defaultEnvironment = environment ?? connectedEnvironments[0];
  const linkedEnvironmentId = target.environmentId ?? defaultEnvironment?.environmentId;
  const linkedEnvironmentConnected = environments.some(
    (entry) =>
      entry.environmentId === linkedEnvironmentId &&
      entry.connection.phase === "connected" &&
      entry.serverConfig !== null,
  );
  const linkedTasksQuery = useEnvironmentQuery(
    target.taskId !== undefined && linkedEnvironmentId !== undefined && linkedEnvironmentConnected
      ? serverEnvironment.scheduledTasksLive({ environmentId: linkedEnvironmentId, input: {} })
      : null,
  );
  const linkedTask = linkedTasksQuery.data?.tasks.find(
    (task) =>
      task.id === target.taskId &&
      linkedEnvironmentId !== undefined &&
      matchesScheduledTaskScope(scope, linkedEnvironmentId, task.projectId),
  );
  // A `taskId` link opens its editor once, the first time the task loads. The editor then owns
  // the session until close, so a disconnect that disables the query cannot drop unsaved edits.
  // An editor the user already opened wins: a late-loading link must not replace its draft.
  const [openedLinkTaskId, setOpenedLinkTaskId] = useState<ScheduledTaskId | undefined>();
  if (target.taskId === undefined && openedLinkTaskId !== undefined) {
    setOpenedLinkTaskId(undefined);
  }
  if (linkedTask && linkedEnvironmentId !== undefined && openedLinkTaskId !== target.taskId) {
    setOpenedLinkTaskId(target.taskId);
    if (editor === null) setEditor({ environmentId: linkedEnvironmentId, task: linkedTask });
  }
  const navigate = useNavigate({ from: "/settings/scheduled-tasks" });
  const closeEditor = () => {
    setEditor(null);
    if (target.taskId === undefined) return;
    void navigate({
      to: "/settings/scheduled-tasks",
      search: ({ taskId: _closed, ...rest }) => rest,
      replace: true,
    });
  };
  const createPermissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(
      environmentIdsKey(connectedEnvironments.map((entry) => entry.environmentId)),
    ),
  );
  const permittedEnvironments = connectedEnvironments.filter(
    (_entry, index) => createPermissions[index],
  );
  const creationEnvironment =
    permittedEnvironments.find(
      (entry) => entry.environmentId === defaultEnvironment?.environmentId,
    ) ?? permittedEnvironments[0];
  const openNew = creationEnvironment
    ? () => setEditor({ environmentId: creationEnvironment.environmentId, task: null })
    : undefined;
  const openExample = creationEnvironment
    ? (template: Partial<DraftState>) =>
        setEditor({ environmentId: creationEnvironment.environmentId, task: null, template })
    : undefined;
  return (
    <SettingsPageContainer
      actions={
        <>
          <Button size="sm" variant="outline" render={<Link to="/automations" />}>
            <T>Open automations</T>
          </Button>
          <Button size="sm" disabled={!openNew} onClick={openNew}>
            <PlusIcon aria-hidden />
            <T>New task</T>
          </Button>
        </>
      }
    >
      <SettingsSearchTarget id={setting("scheduled-tasks").id} className="mh-set-tools-tasks">
        {scope.kind === "unavailable" ? (
          <div className="mh-set-empty">
            <b>{scope.message}</b>
            <p>
              <T>Choose another project or environment above.</T>
            </p>
          </div>
        ) : environments.length === 0 ? (
          <div className="mh-set-empty">
            <b>
              <T>No environments yet</T>
            </b>
            <p>
              <T>Tasks run on an environment. Add one to see and create them.</T>
            </p>
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/settings/connections" replace />}
            >
              <T>Open Connections</T>
            </Button>
          </div>
        ) : (
          <>
            {connectedEnvironments.length > 0 && !creationEnvironment ? (
              <p className="mh-set-hint">
                <T>This connection can see tasks but cannot create or change them.</T>
              </p>
            ) : null}
            {environments.length > 1 ? (
              <ScheduledTaskEnvironmentList
                environmentId={linkedEnvironmentId}
                taskId={target.taskId}
                onEdit={openForEdit}
                onNew={openNew}
                onUseExample={openExample}
              />
            ) : (
              environments.map((entry) => (
                <ScheduledTaskEnvironmentSection
                  key={entry.environmentId}
                  environment={entry}
                  taskId={linkedEnvironmentId === entry.environmentId ? target.taskId : undefined}
                  onEdit={openForEdit}
                  onNew={openNew}
                  onUseExample={openExample}
                />
              ))
            )}
          </>
        )}
      </SettingsSearchTarget>
      {editor ? (
        <ScheduledTaskEditorDialog
          key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
          initialEnvironmentId={editor.environmentId}
          task={editor.task}
          template={editor.template}
          onClose={closeEditor}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

const scheduledTaskCreatePermissionsAtom = environmentAtomList(
  "web-scheduled-task-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

const scheduledTasksListAtom = environmentAtomList("web-scheduled-tasks-list", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

/** What a scheduled task is, where there is none yet. */
function NoScheduledTasks({
  onNew,
  onUseExample,
}: {
  readonly onNew: (() => void) | undefined;
  /** Absent where a task exists but the chosen project or environment hides it. */
  readonly onUseExample: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const inProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    <>
      <div className="mh-set-empty">
        <b>{inProject ? gt`No scheduled tasks in this project` : gt`No scheduled tasks yet`}</b>
        <p>
          <T>
            A task sends a prompt to an agent for you: every day, once, every so often, or when
            another service calls. Each run shows up as a conversation.
          </T>
        </p>
        {onNew ? (
          <Button size="sm" variant="outline" onClick={onNew}>
            <T>New task</T>
          </Button>
        ) : null}
      </div>
      {onUseExample ? <ScheduledTaskExamples onUse={onUseExample} /> : null}
    </>
  );
}

function ScheduledTaskExamples({
  onUse,
}: {
  readonly onUse: (template: Partial<DraftState>) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <SettingsSection title={gt`Start from an example`}>
      {SCHEDULED_TASK_TEMPLATES.map((example) => {
        const title = messages(example.title);
        return (
          <div key={example.id} className="mh-set-item">
            <div className="mh-set-item-body">
              <h3 className="mh-set-item-title">{title}</h3>
              <span className="mh-set-item-note">{messages(example.description)}</span>
            </div>
            <div className="mh-set-item-end">
              <span>{messages(example.badge)}</span>
              <Button
                size="sm"
                variant="outline"
                aria-label={gt`Use example: ${{ title }}`}
                onClick={() => onUse(scheduledTaskExampleDraft(example, messages))}
              >
                <T>Use example</T>
              </Button>
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}

function LinkedTaskUnavailable() {
  return (
    <div className="mh-set-notice" role="status">
      <p>
        <T>
          The task you opened was deleted or belongs to another project. Check the project chosen
          above.
        </T>
      </p>
    </div>
  );
}

function ScheduledTasksError({
  environmentId,
  error,
}: {
  readonly environmentId: EnvironmentId;
  readonly error: string;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  return (
    <div className="mh-set-notice" role="alert">
      <p>
        <T>The tasks could not be loaded.</T> <span className="mh-set-quiet">{error}</span>
      </p>
      <div>
        <Button size="sm" variant="outline" disabled={query.isPending} onClick={query.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    </div>
  );
}

function ScheduledTaskEnvironmentList({
  environmentId,
  taskId,
  onEdit,
  onNew,
  onUseExample,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly taskId: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onNew: (() => void) | undefined;
  readonly onUseExample: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const messages = useMessages();
  const gt = useGT();
  const { scope, environments } = useSettingsScope();
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const queries = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const states = environments.map((environment) => {
    const index = connectedIds.indexOf(environment.environmentId);
    const query = index < 0 ? null : queries[index]!;
    const data = query === null ? null : AsyncResult.getOrElse(query, () => null);
    return {
      environment,
      connected: index >= 0,
      pending: isServerConfigPending(environment),
      timeZone: data?.timeZone,
      hasAnyTask: (data?.tasks.length ?? 0) > 0,
      tasks: data?.tasks.filter((task) =>
        matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
      ),
      error: query?._tag === "Failure" ? formatEnvironmentQueryError(query.cause, messages) : null,
    };
  });
  const linkedState = states.find((state) => state.environment.environmentId === environmentId);
  const linkedTask = linkedState?.tasks?.find((task) => task.id === taskId);

  const loaded = states.filter((state) => state.connected && state.error === null && state.tasks);
  const populated = loaded.filter((state) => state.tasks && state.tasks.length > 0);
  const loading = states.filter(
    (state) => (state.connected || state.pending) && state.error === null && !state.tasks,
  );
  // Until one machine has tasks to show, rows stand in for the list.
  const placeholder = loading.length > 0 && populated.length === 0;
  // Environments with nothing to list. When none has tasks, the empty page already says so.
  const rest = states.filter(
    (state) =>
      !populated.includes(state) &&
      (populated.length > 0 || !loaded.includes(state)) &&
      !(placeholder && loading.includes(state)),
  );

  const hiddenBySelection = loaded.some((state) => state.hasAnyTask);
  return (
    <>
      {taskId && linkedState?.tasks && linkedState.error === null && !linkedTask ? (
        <LinkedTaskUnavailable />
      ) : null}
      {placeholder ? <ScheduledTaskRowsSkeleton /> : null}
      {populated.length === 0 && loaded.length > 0 && !placeholder ? (
        <NoScheduledTasks
          onNew={onNew}
          onUseExample={hiddenBySelection ? undefined : onUseExample}
        />
      ) : null}
      {populated.map(({ environment, tasks, timeZone }) => {
        const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
        return (
          <SettingsSection
            key={environment.environmentId}
            title={primary}
            icon={
              <EnvironmentMachineIcon
                aria-hidden
                kind={resolveEnvironmentMachineKind(environment.serverConfig)}
              />
            }
            description={
              <ScheduledTaskEnvironmentPlace environment={environment} secondary={secondary} />
            }
          >
            {tasks?.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                timeZone={timeZone}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))}
          </SettingsSection>
        );
      })}
      {rest.length > 0 ? (
        <SettingsSection title={populated.length > 0 ? gt`Other environments` : gt`Environments`}>
          {rest.map(({ environment, connected, pending, tasks, error }) => {
            const { primary, secondary } = settingsScopeEnvironmentLabels(
              environment,
              environments,
            );
            const title = (
              <>
                {primary}
                {secondary ? <span className="mh-set-quiet">{secondary}</span> : null}
              </>
            );
            if (!connected && !pending)
              return (
                <SettingsLinkItem
                  key={environment.environmentId}
                  to="/settings/connections"
                  title={title}
                  note={connectionStatusTitle(environment.connection, messages)}
                />
              );
            return (
              <div key={environment.environmentId}>
                <div className="mh-set-item">
                  <div className="mh-set-item-body">
                    <h3 className="mh-set-item-title">{title}</h3>
                    {error !== null ? null : (
                      <span className="mh-set-item-note" role="status">
                        {tasks ? gt`No scheduled tasks` : gt`Loading scheduled tasks`}
                      </span>
                    )}
                  </div>
                </div>
                {error === null ? null : (
                  <ScheduledTasksError environmentId={environment.environmentId} error={error} />
                )}
              </div>
            );
          })}
        </SettingsSection>
      ) : null}
    </>
  );
}

function ScheduledTaskEnvironmentPlace({
  environment,
  secondary,
}: {
  readonly environment: EnvironmentPresentation;
  readonly secondary: string;
}) {
  const transport = useEnvironmentTransportLabel(environment);
  return secondary && secondary !== transport ? `${secondary}, ${transport}` : transport;
}

function ScheduledTaskEnvironmentSection({
  environment,
  taskId,
  onEdit,
  onNew,
  onUseExample,
}: {
  readonly environment: EnvironmentPresentation;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onNew: (() => void) | undefined;
  readonly onUseExample: ((template: Partial<DraftState>) => void) | undefined;
}) {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const connected =
    environment.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.scheduledTasksLive({
          environmentId: environment.environmentId,
          input: {},
        })
      : null,
    useMessages(),
  );
  const tasks = tasksQuery.data?.tasks.filter((task) =>
    matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
  );
  const hasAnyTask = (tasksQuery.data?.tasks.length ?? 0) > 0;
  const linkedTask = tasks?.find((task) => task.id === taskId);
  if (isServerConfigPending(environment)) return <ScheduledTaskRowsSkeleton />;
  if (!connected)
    return (
      <div className="mh-set-empty">
        <b>{gt`${{ environment: environment.label }} is not connected`}</b>
        <p>
          <T>Its tasks appear here once it connects again.</T>
        </p>
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" replace />}>
          <T>Open Connections</T>
        </Button>
      </div>
    );
  if (tasksQuery.error)
    return (
      <ScheduledTasksError environmentId={environment.environmentId} error={tasksQuery.error} />
    );
  if (!tasks) return <ScheduledTaskRowsSkeleton />;
  return (
    <>
      {taskId && !linkedTask ? <LinkedTaskUnavailable /> : null}
      {tasks.length === 0 ? (
        <NoScheduledTasks onNew={onNew} onUseExample={hasAnyTask ? undefined : onUseExample} />
      ) : (
        <SettingsSection title={gt`Tasks`} hideTitle>
          {tasks.map((task) => (
            <ScheduledTaskRow
              key={task.id}
              environmentId={environment.environmentId}
              task={task}
              timeZone={tasksQuery.data?.timeZone}
              onEdit={() => onEdit(environment.environmentId, task)}
            />
          ))}
        </SettingsSection>
      )}
    </>
  );
}

const SKELETON_ROWS = [0, 1] as const;

function ScheduledTaskRowsSkeleton() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading scheduled tasks…`}>
      {SKELETON_ROWS.map((row) => (
        <div key={row} aria-hidden className="mh-set-item">
          <div className="mh-set-item-body">
            <div className="space-y-2">
              <Skeleton shape="pill" className="h-4 w-40" />
              <Skeleton shape="pill" className="h-3 w-full max-w-sm" />
              <Skeleton shape="pill" className="h-3 w-48" />
            </div>
          </div>
          <div className="mh-set-item-end">
            <Skeleton shape="pill" className="h-5 w-9" />
            <Skeleton className="size-7" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ScheduledTaskRow({
  environmentId,
  task,
  timeZone,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onEdit: () => void;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [busy, setBusy] = useState(false);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const isWebhook = task.schedule.type === "webhook";
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action === "delete") {
      const message = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
    }
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update scheduled task`,
          description: atomCommandFailureMessage(result, await getMessages()),
        }),
      );
    }
  };
  return (
    <div className="mh-set-item mh-set-tools-task">
      <div className="mh-set-item-body">
        <h3 className="mh-set-item-title">
          {canOperate ? (
            <button
              type="button"
              aria-haspopup="dialog"
              className="mh-set-tools-task-open"
              onClick={onEdit}
            >
              <bdi dir={textDirection(task.title)}>{task.title}</bdi>
            </button>
          ) : (
            <bdi dir={textDirection(task.title)}>{task.title}</bdi>
          )}
        </h3>
        <p dir="auto" className="mh-set-tools-task-prompt">
          {task.prompt}
        </p>
        <p className="mh-set-tools-task-facts">
          <span>
            {scheduleLabel(
              task.schedule,
              timestampFormat,
              timeZone,
              task.nextRunAt,
              messages,
              locale,
            )}
          </span>
          <ScheduledTaskNext task={task} />
          <ScheduledTaskPlace environmentId={environmentId} task={task} />
          <ScheduledTaskLastRun task={task} />
          {task.createdFrom && task.createdFrom.threadId !== task.threadId ? (
            <span>
              <T>
                Scheduled by{" "}
                <Var>
                  <ScheduledTaskThreadLink
                    environmentId={environmentId}
                    reference={task.createdFrom}
                  />
                </Var>
              </T>
            </span>
          ) : null}
        </p>
        {task.lastRunError ? <p className="mh-set-tools-error">{task.lastRunError}</p> : null}
      </div>
      <div className="mh-set-item-end">
        <span>
          {task.enabled
            ? gt({ context: "a scheduled task that runs" })`On`
            : gt({ context: "a scheduled task that does not run" })`Paused`}
        </span>
        <Switch
          checked={task.enabled}
          disabled={busy || !canOperate}
          aria-label={gt`Enable ${{ title: task.title }}`}
          onCheckedChange={() => void act("toggle")}
        />
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                disabled={busy || !canOperate}
                aria-label={gt`Actions for ${{ title: task.title }}`}
              />
            }
          >
            <MoreHorizontalIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onEdit}>
              <PencilIcon />
              <T>Edit</T>
            </MenuItem>
            {isWebhook ? (
              <MenuItem onClick={() => setRequestsOpen(true)}>
                <InboxIcon />
                <T>Recent requests</T>
              </MenuItem>
            ) : (
              <MenuItem onClick={() => void act("run")}>
                <PlayIcon />
                <T>Run now</T>
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem onClick={() => void act("delete")}>
              <Trash2Icon />
              <T context="verb, delete the scheduled task">Delete</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
        {requestsOpen ? (
          <WebhookRequestsDialog
            environmentId={environmentId}
            task={task}
            onClose={() => setRequestsOpen(false)}
          />
        ) : null}
      </div>
    </div>
  );
}

function ScheduledTaskNext({ task }: { readonly task: ScheduledTask }) {
  if (task.blockedByPolicy !== undefined) return <span>{task.blockedByPolicy}</span>;
  if (!task.enabled) return null;
  return (
    <span>
      {task.schedule.type === "webhook" ? (
        <T>Listening for requests</T>
      ) : task.nextRunAt ? (
        <T>
          Next run <ScheduledRelativeLabel value={task.nextRunAt} />
        </T>
      ) : (
        <T>Not scheduled</T>
      )}
    </span>
  );
}

/** Where its runs happen: the conversation they continue, or the project and its workspace. */
function ScheduledTaskPlace({
  environmentId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
}) {
  const gt = useGT();
  const project = useProjects().find(
    (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
  );
  const projectsKnown = useEnvironmentShellHasSnapshot(environmentId);
  if (task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread")
    return (
      <span>
        {project ? (
          <T>
            <Var>
              <bdi>{project.title}</bdi>
            </Var>
            , in{" "}
            <ScheduledTaskThreadLink
              environmentId={environmentId}
              reference={{ threadId: task.threadId }}
            />
          </T>
        ) : (
          <ScheduledTaskThreadLink
            environmentId={environmentId}
            reference={{ threadId: task.threadId }}
          />
        )}
      </span>
    );
  if (!project && !projectsKnown) return null;
  const name = project?.title ?? gt`A removed project`;
  return (
    <span>
      {task.workspaceStrategy.type === "worktree"
        ? gt`${{ project: name }}, in a new worktree`
        : task.workspaceStrategy.type === "root"
          ? gt`${{ project: name }}, in its checkout`
          : gt`${{ project: name }}, in a specific checkout`}
    </span>
  );
}

function ScheduledTaskLastRun({ task }: { readonly task: ScheduledTask }) {
  const gt = useGT();
  const status = reportedScheduledRunStatus(task);
  if (status === "never") return null;
  if (status === "queued")
    return <span>{gt({ context: "scheduled task run status" })`Queued`}</span>;
  if (status === "running")
    return <span>{gt({ context: "scheduled task run status" })`Running now`}</span>;
  const failed = status === "failed";
  if (task.lastRunAt === null)
    return (
      <span data-tone={failed ? "bad" : undefined}>
        {failed ? gt`Last run failed` : gt`Last run succeeded`}
      </span>
    );
  return failed ? (
    <span data-tone="bad">
      <T>
        Last run failed <ScheduledRelativeLabel value={task.lastRunAt} />
      </T>
    </span>
  ) : (
    <span>
      <T>
        Last run succeeded <ScheduledRelativeLabel value={task.lastRunAt} />
      </T>
    </span>
  );
}

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();

function ScheduledTaskThreadLink({
  environmentId,
  reference,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: OrchestrationV2ThreadReference;
}) {
  const gt = useGT();
  const ref = threadReferenceRef(reference, environmentId);
  const title =
    useThreadTitle(ref, environmentId) || reference.title?.trim() || gt`Open conversation`;
  const open = useLinkedThreadOpen(environmentId, ref.environmentId);
  const linkProps = { className: "mh-set-tools-task-link", dir: textDirection(title) };
  return open === "direct" ? (
    <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} {...linkProps}>
      {title}
    </Link>
  ) : (
    <Link
      to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
      params={linkedThreadRouteParams({ viaEnvironmentId: environmentId, ...ref })}
      {...linkProps}
    >
      {title}
    </Link>
  );
}

/** Failures need attention; every other outcome is the task doing what it was told. */
function requestTone(outcome: string): "bad" | undefined {
  return outcome === "dispatch_failed" || outcome === "rejected_signature" ? "bad" : undefined;
}

function WebhookRequestsDialog({
  environmentId,
  task,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onClose: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const deliveriesQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDeliveries({
      environmentId,
      input: { id: task.id, acceptAnyOutcome: true },
    }),
    messages,
  );
  const [selectedId, setSelectedId] = useState<ScheduledTaskWebhookDeliverySummary["id"] | null>(
    null,
  );
  const selectedQuery = useEnvironmentQuery(
    selectedId === null
      ? null
      : serverEnvironment.scheduledTaskWebhookDelivery({
          environmentId,
          input: { id: task.id, deliveryId: selectedId, acceptAnyOutcome: true },
        }),
    messages,
  );
  const deliveries = deliveriesQuery.data?.deliveries ?? null;
  const selected = selectedQuery.data?.delivery ?? null;
  const error = selectedId === null ? deliveriesQuery.error : selectedQuery.error;
  const actionRef = useRef<HTMLButtonElement>(null);
  const openRequest = (id: ScheduledTaskWebhookDeliverySummary["id"]) => {
    // The row that was pressed goes away; the way back takes the focus.
    flushSync(() => setSelectedId(id));
    actionRef.current?.focus();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Recent requests</T>
          </DialogTitle>
          <DialogDescription>
            {gt`What called “${{ title: task.title }}” and what came of it.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? (
            <p className="mh-set-tools-error" role="alert">
              {error}
            </p>
          ) : null}
          {selectedId !== null && selected === null && selectedQuery.error === null ? (
            <p className="mh-set-empty" role="status">
              <T>Loading the request</T>
            </p>
          ) : selected ? (
            <div className="mh-set-tools-request-detail">
              <dl className="mh-set-facts">
                <dt>
                  <T>Outcome</T>
                </dt>
                <dd>
                  <b
                    className="mh-set-tools-outcome"
                    data-tone={selected.pendingWindow ? undefined : requestTone(selected.outcome)}
                  >
                    {webhookDeliveryLabel(selected, messages)}
                  </b>
                  {selected.error ? <p>{selected.error}</p> : null}
                </dd>
                <dt>
                  <T>Received</T>
                </dt>
                <dd>
                  <ScheduledRelativeLabel value={selected.receivedAt} />
                  {", "}
                  {selected.method}
                </dd>
                {selected.signatureVerified ? (
                  <>
                    <dt>
                      <T>Signature</T>
                    </dt>
                    <dd>
                      <T>Verified</T>
                    </dd>
                  </>
                ) : null}
                {selected.missingFields.length > 0 ? (
                  <>
                    <dt>
                      <T>Empty placeholders</T>
                    </dt>
                    <dd>{selected.missingFields.join(", ")}</dd>
                  </>
                ) : null}
              </dl>
              <RequestBlock
                title={selected.pendingWindow ? gt`Scheduled run` : gt`Prompt sent to the agent`}
              >
                {selected.renderedPrompt ??
                  (selected.pendingWindow
                    ? gt`Runs when the waiting time ends. No run has started yet.`
                    : gt`No run was started for this request.`)}
              </RequestBlock>
              <RequestBlock title={gt`Headers`}>
                {Object.entries(selected.headers)
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\n")}
              </RequestBlock>
              {selected.query ? (
                <RequestBlock title={gt`Query`}>{selected.query}</RequestBlock>
              ) : null}
              <RequestBlock title={selected.bodyTruncated ? gt`Body (shortened)` : gt`Body`}>
                {selected.body || gt`(empty)`}
              </RequestBlock>
            </div>
          ) : selectedId !== null ? null : deliveries === null ? (
            error ? null : (
              <p className="mh-set-empty" role="status">
                <T>Loading requests</T>
              </p>
            )
          ) : deliveries.length === 0 ? (
            <div className="mh-set-empty">
              <b>
                <T>No requests yet</T>
              </b>
              <p>
                <T>Each call to the task's webhook URL shows up here.</T>
              </p>
            </div>
          ) : (
            <ul className="mh-set-tools-requests">
              {deliveries.map((delivery) => (
                <li key={delivery.id}>
                  <button
                    type="button"
                    className="mh-set-item mh-set-tools-request"
                    onClick={() => openRequest(delivery.id)}
                  >
                    <span className="mh-set-item-body">
                      <span
                        className="mh-set-item-title mh-set-tools-outcome"
                        data-tone={
                          delivery.pendingWindow ? undefined : requestTone(delivery.outcome)
                        }
                      >
                        {webhookDeliveryLabel(delivery, messages)}
                      </span>
                      <span className="mh-set-item-note">
                        <ScheduledRelativeLabel value={delivery.receivedAt} />
                        {", "}
                        {delivery.method}
                        {delivery.missingFields.length > 0 ? (
                          <>
                            {", "}
                            {gt`${plural(
                              { count: delivery.missingFields.length },
                              {
                                one: part`${{ count: delivery.missingFields.length }} empty placeholder`,
                                other: part`${{ count: delivery.missingFields.length }} empty placeholders`,
                              },
                            )}`}
                          </>
                        ) : null}
                      </span>
                      {delivery.outcome === "filtered" && delivery.error ? (
                        <span className="mh-set-item-note">{delivery.error}</span>
                      ) : null}
                    </span>
                    <span className="mh-set-item-end">
                      <ChevronRightIcon aria-hidden />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            ref={actionRef}
            variant="outline"
            size="sm"
            disabled={selectedId === null && deliveriesQuery.isPending}
            onClick={selectedId === null ? deliveriesQuery.refresh : () => setSelectedId(null)}
          >
            {selectedId === null ? gt`Refresh` : gt`Back`}
          </Button>
          <DialogClose render={<Button size="sm" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function RequestBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mh-set-tools-field">
      <h3 className="mh-set-tools-label">{title}</h3>
      <pre tabIndex={0}>{children}</pre>
    </section>
  );
}

function WebhookEndpointField({
  environmentId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRotate = useAtomValue(
    serverEnvironment.rotateScheduledTaskWebhookToken.permissionAtom(environmentId),
  );
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "webhook URL",
      unavailableMessage: msg("Clipboard API is unavailable while copying webhook URL."),
      failureMessage: msg("Failed to copy webhook URL to the clipboard."),
    },
  });
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
  });
  const [rotating, setRotating] = useState(false);
  const endpoint = task?.webhook;
  if (!task || !endpoint) {
    return (
      <div className="mh-set-tools-field">
        <p className="mh-set-tools-label">
          <T>Webhook URL</T>
        </p>
        <p className="mh-set-tools-help">
          <T>The address to call appears here after you save.</T>
        </p>
      </div>
    );
  }
  const { address: url, copyable, note } = webhookAddress(endpoint, httpBaseUrl, messages);
  const rotateUrl = async () => {
    const confirmed =
      (await requestConfirmDialog(
        `${gt`Rotate this webhook URL?`}\n${gt`The current URL stops working.`}`,
        {
          variant: "destructive",
        },
      )) ?? window.confirm(gt`Rotate this webhook URL? The current URL stops working.`);
    if (!confirmed) return;
    setRotating(true);
    const result = await rotate({ environmentId, input: { id: task.id } });
    setRotating(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not rotate webhook URL`,
          description: atomCommandFailureMessage(result, await getMessages()),
        }),
      );
    }
  };
  return (
    <Field
      id="scheduled-task-webhook-url"
      label={gt`Webhook URL`}
      help={
        note !== null || endpoint.url !== null ? (
          <>
            {note}
            {endpoint.url !== null ? <WebhookDeliveryMode environmentId={environmentId} /> : null}
          </>
        ) : undefined
      }
    >
      {(control) => (
        <div className="mh-set-tools-inline">
          <Input
            {...control}
            readOnly
            font="mono"
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            variant="outline"
            type="button"
            disabled={!copyable}
            onClick={() => copyToClipboard(url, undefined)}
          >
            <CopyIcon aria-hidden />
            {isCopied ? gt`Copied` : gt`Copy`}
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={rotating || !canRotate}
            onClick={() => void rotateUrl()}
          >
            <T context="verb, replace the webhook URL">Rotate</T>
          </Button>
        </div>
      )}
    </Field>
  );
}

function WebhookDeliveryMode({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const cloudLink = usePrimaryCloudLinkState();
  if (cloudLink.target?.environmentId !== environmentId || cloudLink.data === null) return null;
  return (
    <>
      {cloudLink.data.holdWebhooksWhileOffline
        ? gt`Held for up to 24 hours while this environment is offline. `
        : gt`Forwarded live. Requests fail while this environment is offline. `}
      <Link to="/settings/access" className="mh-set-tools-task-link">
        <T>Change in Sharing and access</T>
      </Link>
    </>
  );
}

function ScheduledTaskEditorDialog({
  initialEnvironmentId,
  task,
  template,
  onClose,
  onSaved,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly template?: Partial<DraftState> | undefined;
  readonly onClose: () => void;
  readonly onSaved?: ((environmentId: EnvironmentId, task: ScheduledTask) => void) | undefined;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      // A stray click outside would discard the unsaved draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      {/* The form owns the draft so a keystroke re-renders it, not the dialog chrome. */}
      <DialogPopup className="max-w-xl">
        <ScheduledTaskEditorForm
          initialEnvironmentId={initialEnvironmentId}
          task={task}
          template={template}
          saving={saving}
          onSavingChange={setSaving}
          onClose={onClose}
          onSaved={onSaved}
        />
      </DialogPopup>
    </Dialog>
  );
}

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: msg("A new conversation each run"),
  continue: msg("One conversation that continues"),
  fresh_session: msg("One conversation, starting fresh each run"),
};

export function useScheduledTaskThreadTitle(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): string | null {
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shellTitle = useQuietThreadShellSelector(ref, selectShellTitle);
  // The shell can omit older settled threads; their family read still carries the row.
  const family = useEnvironmentQuery(
    ref !== null && shellTitle === null
      ? threadFamilies.familyAtom(environmentId, ref.threadId)
      : null,
  );
  return (
    shellTitle ?? family.data?.threads.find((row) => row.id === threadId)?.title.trim() ?? null
  );
}

function ScheduledTaskDestination({
  environmentId,
  projectId,
  threadId,
  threadMode,
  disabled,
  onSelect,
  onThreadModeChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly threadId: ThreadId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly disabled: boolean;
  readonly onSelect: (threadId: ThreadId) => void;
  /** Absent on servers that predate thread modes. */
  readonly onThreadModeChange: ((mode: ScheduledTaskThreadMode) => void) | undefined;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const threadTitle = useScheduledTaskThreadTitle(environmentId, threadId);
  const currentLabel =
    ref !== null
      ? threadTitle || gt`Conversation ${{ id: ref.threadId }}`
      : threadMode === "new_thread"
        ? gt`A new conversation each run`
        : gt`Started by the first run`;
  const shells = useDestinationThreadShells(open);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(open && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    ...(projectId
      ? { projectIdsByEnvironment: { [environmentId]: [projectId as ProjectId] } }
      : {}),
  });
  const rows = scheduledTaskDestinationRows(shells, {
    environmentId,
    projectId,
    current: threadId === null ? null : { id: threadId, title: currentLabel },
    query,
    untitledTitle: gt`Untitled conversation`,
  });
  const items = rows.map((row) => row.id);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const detail =
    threadMode === "new_thread"
      ? gt`Each run starts a conversation with the workspace and model below.`
      : ref === null
        ? threadMode === "continue"
          ? gt`The first run starts a conversation with the workspace and model below. Later runs continue it.`
          : gt`The first run starts a conversation with the workspace and model below. Later runs post there without the earlier runs' context.`
        : threadMode === "continue"
          ? gt`Each run continues this conversation, in its workspace and with its model.`
          : gt`Each run posts in this conversation, in its workspace and without the earlier runs' context.`;
  const help =
    threadMode === "new_thread"
      ? detail
      : `${detail} ${gt`Deleting the conversation also deletes this task.`}`;
  const picker = (control: FieldControl) => (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open && !disabled}
      onOpenChange={handleOpenChange}
      value={threadId}
      onValueChange={(value) => {
        if (value !== null && value !== threadId) onSelect(value);
        handleOpenChange(false);
      }}
    >
      <ComboboxTrigger
        {...control}
        disabled={disabled}
        render={<Button variant="outline" />}
        className="w-full justify-between"
      >
        <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start" dir={textDirection(currentLabel)}>
          {currentLabel}
        </span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="bottom" className="w-80">
        <ComboboxSearchInput
          aria-label={gt`Search conversations`}
          placeholder={gt`Search conversations`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No conversations found.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-72">
          {rows.map((row, index) => (
            <ComboboxItem key={row.id} index={index} value={row.id}>
              <span className="block truncate" dir={textDirection(row.title)}>
                {row.title}
              </span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
  if (!onThreadModeChange)
    return (
      <Field id="scheduled-task-destination" label={gt`Conversation`} help={help}>
        {picker}
      </Field>
    );
  return (
    <>
      <Field
        id="scheduled-task-destination"
        label={gt`Conversation`}
        help={threadMode === "new_thread" ? help : undefined}
      >
        {(control) => (
          <Select
            value={threadMode}
            onValueChange={(value) => onThreadModeChange(value as ScheduledTaskThreadMode)}
          >
            <SelectTrigger {...control}>
              <SelectValue>{messages(THREAD_MODE_LABELS[threadMode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {messages(THREAD_MODE_LABELS[mode])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </Field>
      {threadMode === "new_thread" ? null : (
        <Field id="scheduled-task-destination-thread" label={gt`Which conversation`} help={help}>
          {picker}
        </Field>
      )}
    </>
  );
}

/** One way a task can start, with what it means. */
function ScheduleKind({
  value,
  title,
  note,
  disabled = false,
}: {
  value: ScheduleMode;
  title: string;
  note: string;
  disabled?: boolean;
}) {
  return (
    <label className="mh-set-tools-kind" data-disabled={disabled ? "" : undefined}>
      <Radio value={value} disabled={disabled} />
      <span>
        <b>{title}</b>
        <small>{note}</small>
      </span>
    </label>
  );
}

/** Whether a field is being worked on, or has been left and can say what is wrong. */
type FieldCheck = "editing" | "checked";

function usesAdvancedSettings(draft: DraftState): boolean {
  return (
    draft.signatureEnabled ||
    draft.filters.length > 0 ||
    draft.maxDeliveryAgeMinutes !== "" ||
    draft.replayKey !== "" ||
    draft.coalesceKey !== "" ||
    draft.coalesceWindowSeconds !== ""
  );
}

function ScheduleZone({
  value,
  machine,
  onChange,
}: {
  value: string | undefined;
  machine: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const gt = useGT();
  const [zones] = useState(() =>
    listIanaTimeZones([value, machine, "UTC", Intl.DateTimeFormat().resolvedOptions().timeZone]),
  );
  return (
    <Field id="scheduled-task-zone" label={gt`Time zone`}>
      {(control) => (
        <select
          {...control}
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">
            {machine ? gt`Machine default (${{ zone: machine }})` : gt`Machine default`}
          </option>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function ScheduledTaskEditorForm({
  inline = false,
  initialEnvironmentId,
  task,
  template,
  saving,
  onSavingChange: setSaving,
  onClose,
  onSaved,
}: {
  readonly inline?: boolean;
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly template?: Partial<DraftState> | undefined;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
  readonly onSaved?: ((environmentId: EnvironmentId, task: ScheduledTask) => void) | undefined;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const { scope, environments, connectedEnvironments } = useSettingsScope();
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  // Older servers reject one-time schedules, so offer Once only where it can save.
  const offersOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true ||
    task?.schedule.type === "once";
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const offersSendMode =
    environment?.serverConfig?.environment.capabilities.scheduledTaskSendMode === true;
  const offersGateScripts =
    environment?.serverConfig?.environment.capabilities.scheduledTaskGateScripts === true;
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const allProjects = useProjects();
  const projectsOn = (id: EnvironmentId) =>
    allProjects.filter(
      (project) => project.environmentId === id && matchesScheduledTaskScope(scope, id, project.id),
    );
  const scopedProjects = projectsOn(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const managedPolicy = useManagedPolicy(environmentId);
  const webhookDenial = managedCapabilityDenial(managedPolicy, "webhookTasks", messages);
  const [draft, setDraft] = useState<DraftState>(() =>
    task
      ? taskToDraft(task)
      : {
          ...EMPTY_DRAFT,
          ...template,
          projectId: defaultScheduledTaskProjectId(scopedProjects, scope),
        },
  );
  const [checks, setChecks] = useState<ReadonlyMap<TaskDraftField, FieldCheck>>(new Map());
  const [advancedOpen, setAdvancedOpen] = useState(() => usesAdvancedSettings(draft));
  const formRef = useRef<HTMLFieldSetElement>(null);
  // Pinned first. The chosen project stays listed after it is archived.
  const projects = scopedProjects
    .filter(
      (project) =>
        project.archivedAt == null ||
        project.id === draft.projectId ||
        project.id === task?.projectId,
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const submissionPending = useRef(false);
  const [initialDraft] = useState(draft);
  const saved = useRef(false);
  useBlocker({
    disabled: !inline,
    shouldBlockFn: () =>
      !saved.current &&
      (submissionPending.current ||
        (draft !== initialDraft && !window.confirm(gt`Discard your unsaved automation changes?`))),
    enableBeforeUnload: false,
  });
  const editingTaskMissing =
    draft.editingId !== null &&
    tasksQuery.data !== null &&
    !tasksQuery.data.tasks.some((entry) => entry.id === draft.editingId);
  const timeZone = draft.timeZone ?? tasksQuery.data?.timeZone;
  const runAtZone = scheduleTimeZoneLabel(timeZone);
  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === draft.editingId) ?? null)
    : task;
  const hasStoredSecret =
    liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret === true;
  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  const automaticBaseRef =
    draft.workspaceMode === "worktree" && !trimAsciiWhitespace(draft.baseRef);
  const automaticBaseRefs = usePaginatedBranches({
    environmentId,
    cwd: automaticBaseRef ? (selectedProject?.workspaceRoot ?? null) : null,
    query: "",
  });
  const worktreeBaseRef = scheduledTaskWorktreeBaseRef(draft.baseRef, automaticBaseRefs.refs);
  // Until the project's refs load, the automatic base would save as `main`. A failed lookup falls back to it.
  const automaticBaseRefLoading =
    automaticBaseRef &&
    selectedProject !== undefined &&
    automaticBaseRefs.data === null &&
    automaticBaseRefs.error === null;
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );

  const firstInstance = instanceEntries[0];
  const draftSelection = draft.modelSelection;
  const missingAccount =
    draftSelection !== null &&
    !instanceEntries.some(
      (entry) => entry.instanceId === draftSelection.instanceId && entry.enabled,
    );
  const activeSelection =
    missingAccount && inline && !draft.threadId
      ? null
      : draftSelection && (!missingAccount || inline)
        ? draftSelection
        : scheduledTaskDefaultModel(
            { settings, providers, managedPolicy },
            selectedProject ?? null,
          );
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === activeInstanceId);
  const bound = draft.threadId !== "";
  const boundModelSelection = useThreadModelSelection(
    bound ? scopeThreadRef(environmentId, draft.threadId as ThreadId) : null,
  );
  // Bound runs use the thread's current model, so the locked picker shows that one.
  const shownSelection = bound
    ? boundModelSelection
    : { instanceId: activeInstanceId, model: activeModel };
  const shownInstanceId = shownSelection?.instanceId ?? activeInstanceId;
  const shownModel = shownSelection?.model ?? "";
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shownInstanceId,
    shownModel,
  );
  // Tasks have no mode picker; a mode above the administrator's ceiling would fail every run.
  const runtimeMode =
    clampManagedRuntimeMode(environment?.serverConfig?.managedPolicy, draft.runtimeMode) ??
    draft.runtimeMode;
  const runtimeModeOption = resolveRuntimeModeOption(
    runtimeMode,
    messages,
    activeEntry?.snapshot.runtimeModeDescriptions,
  );
  const webhookRefused =
    draft.scheduleMode === "webhook" && webhookDenial !== undefined && draft.enabled;
  const sendWebhookSettings = cannotInheritWebhookSettings(
    task?.schedule.type,
    liveTask?.schedule.type,
  );
  const errors = scheduledTaskDraftErrors(
    draft,
    {
      projectKnown: projects.some((project) => project.id === selectedProjectId),
      modelKnown: activeSelection !== null,
      offersOnce,
      hasStoredSecret,
      sendWebhookSettings,
    },
    messages,
  );
  const errorFor = (field: TaskDraftField) =>
    checks.get(field) === "checked" ? errors.get(field) : undefined;

  const update = (change: (current: DraftState) => DraftState) => setDraft(change);
  const startEditing = (field: TaskDraftField) =>
    setChecks((current) => new Map(current).set(field, "editing"));
  const stopEditing = (field: TaskDraftField) =>
    setChecks((current) =>
      current.get(field) === "editing" ? new Map(current).set(field, "checked") : current,
    );
  /** For a typed value: it says nothing while it is being fixed and is checked on leaving. */
  const typed = (
    field: TaskDraftField,
    change: (current: DraftState, value: string) => DraftState,
  ) => ({
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const { value } = event.target;
      startEditing(field);
      update((current) => change(current, value));
    },
    onBlur: () => stopEditing(field),
  });

  const chooseKind = (mode: ScheduleMode) =>
    update((current) => {
      const suggested = mode === "once" && !current.runAt ? nextLocalHour(Date.now()) : null;
      return {
        ...current,
        scheduleMode: mode,
        // Keep the instant too, so an hour that repeats when clocks go back stays exact.
        ...(suggested === null
          ? {}
          : { runAt: toDateTimeLocalValue(suggested), savedRunAt: suggested.toISOString() }),
        prompt:
          mode === "webhook" && !current.prompt.trim() ? DEFAULT_WEBHOOK_PROMPT : current.prompt,
      };
    });

  const showErrors = () => {
    flushSync(() => {
      setChecks(new Map([...errors.keys()].map((field) => [field, "checked" as const])));
      if ([...errors.keys()].some(isAdvancedTaskField)) setAdvancedOpen(true);
    });
    formRef.current
      ?.querySelector<HTMLElement>("[data-invalid] :is(input, textarea, button, [role='radio'])")
      ?.focus();
  };

  const submit = async () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      editingTaskMissing ||
      !connected ||
      tasksQuery.data === null ||
      automaticBaseRefLoading
    )
      return;
    const selection = activeSelection;
    const schedule = scheduleFromDraft(draft, sendWebhookSettings);
    if (errors.size > 0 || selection === null || schedule === null) {
      showErrors();
      return;
    }
    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      draft.workspaceMode === "root"
        ? { type: "root" }
        : draft.workspaceMode === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() }
          : {
              type: "worktree",
              baseRef: worktreeBaseRef,
              startFromOrigin: draft.startFromOrigin,
            };
    const input: ScheduledTaskUpsertInput = {
      ...(draft.editingId ? { id: draft.editingId as ScheduledTaskId, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      enabled: draft.enabled,
      schedule,
      projectId: selectedProjectId as ProjectId,
      threadId: bound ? (draft.threadId as ThreadId) : null,
      ...(draft.threadId === "" && draft.savedThreadId !== "" ? { unbindThread: true } : {}),
      ...(offersThreadModes ? { threadMode: draft.threadMode } : {}),
      // Only an edited mode is sent, so a stale form keeps a mode changed elsewhere.
      ...(draft.sendMode === (task?.sendMode ?? "queue") ? {} : { sendMode: draft.sendMode }),
      workspaceStrategy,
      modelSelection: selection,
      runtimeMode,
      interactionMode: draft.interactionMode,
      ...(offersGateScripts ? { gateScript: draft.gateScript.trim() || null } : {}),
      creationSource: "web",
    };
    // Lock before React renders, and keep successful creates locked until the form closes.
    submissionPending.current = true;
    setSaving(true);
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save scheduled task`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : String(error),
          }),
        );
      }
      return;
    }
    saved.current = true;
    onSaved?.(environmentId, result.value.task);
    if (!inline) onClose();
  };

  const save = (
    <Button
      size="sm"
      disabled={
        !canOperate ||
        saving ||
        editingTaskMissing ||
        !connected ||
        !tasksQuery.data ||
        automaticBaseRefLoading ||
        webhookRefused
      }
      onClick={() => void submit()}
    >
      {inline
        ? draft.editingId
          ? gt`Save changes`
          : gt`Create automation`
        : draft.editingId
          ? gt`Save task`
          : gt`Create task`}
    </Button>
  );
  const Panel = inline ? Fragment : DialogPanel;
  return (
    <>
      {!inline && (
        <DialogHeader>
          <DialogTitle>{draft.editingId ? gt`Edit task` : gt`New task`}</DialogTitle>
          <DialogDescription>
            <T>A prompt that runs on a schedule, or when another service calls.</T>
          </DialogDescription>
        </DialogHeader>
      )}
      <Panel>
        {/* Fieldsets default to min-width: min-content, which lets one wide control widen the form past the dialog. */}
        <fieldset ref={formRef} disabled={saving} className="mh-set-tools-form">
          {!connected ? (
            <p className="mh-set-tools-error" role="status">
              <T>Reconnect this environment before saving. What you have entered stays here.</T>
            </p>
          ) : null}
          {tasksQuery.error ? (
            <p className="mh-set-tools-error" role="status">
              {tasksQuery.error}
            </p>
          ) : null}
          {editingTaskMissing ? (
            <p className="mh-set-tools-error" role="status">
              <T>This scheduled task no longer exists.</T>
            </p>
          ) : null}
          {connected && !canOperate ? (
            <p className="mh-set-tools-help" role="status">
              <T>This connection can see the task but cannot save it.</T>
            </p>
          ) : null}

          <FormSection title={gt`What to do`}>
            <Field id="scheduled-task-title" label={gt`Name`} error={errorFor("title")}>
              {(control) => (
                <Input
                  {...control}
                  placeholder={gt`Check for new Sentry issues`}
                  dir={textDirection(draft.title)}
                  value={draft.title}
                  {...typed("title", (current, title) => ({ ...current, title }))}
                />
              )}
            </Field>
            <Field
              id="scheduled-task-prompt"
              label={inline ? gt`Instructions` : gt`Prompt`}
              help={
                draft.scheduleMode === "webhook"
                  ? gt`Use ${{ bodyPath: "{{body.path}}" }}, ${{ headerName: "{{headers.name}}" }}, ${{ queryName: "{{query.name}}" }}, ${{ body: "{{body}}" }} or ${{ request: "{{request}}" }} for parts of the request. Only what the prompt names reaches the agent.`
                  : undefined
              }
              error={errorFor("prompt")}
            >
              {(control) => (
                <Textarea
                  {...control}
                  className="max-h-64 overflow-y-auto"
                  placeholder={gt`What should the agent do each time this runs?`}
                  dir={markdownProseDirection(draft.prompt)}
                  value={draft.prompt}
                  {...typed("prompt", (current, prompt) => ({ ...current, prompt }))}
                />
              )}
            </Field>
          </FormSection>

          <FormSection title={gt`Where it runs`}>
            {environments.length > 1 ? (
              <Field id="scheduled-task-environment" label={gt`Runs on`}>
                {(control) => (
                  <Select
                    value={environmentId}
                    disabled={task !== null || saving}
                    onValueChange={(id) => {
                      const next = connectedEnvironments.find(
                        (entry) => entry.environmentId === id,
                      );
                      if (!next) return;
                      setEnvironmentId(next.environmentId);
                      update((current) => ({
                        ...unbindDraftFromThread(current),
                        projectId: defaultScheduledTaskProjectId(
                          projectsOn(next.environmentId),
                          scope,
                        ),
                        modelSelection: null,
                        baseRef: "",
                        startFromOrigin: true,
                        existingWorktreePath: "",
                      }));
                    }}
                  >
                    <SelectTrigger {...control}>
                      <SelectValue>
                        <span className="flex items-center gap-2">
                          <EnvironmentMachineIcon
                            aria-hidden
                            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                            className="size-4"
                          />
                          <span dir={environment ? textDirection(environment.label) : undefined}>
                            {environment?.label ?? gt`Unavailable environment`}
                          </span>
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {connectedEnvironments.map((entry) => {
                        const { secondary } = settingsScopeEnvironmentLabels(
                          entry,
                          connectedEnvironments,
                        );
                        return (
                          <SelectItem
                            key={entry.environmentId}
                            value={entry.environmentId}
                            label={entry.label}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <EnvironmentMachineIcon
                                aria-hidden
                                kind={resolveEnvironmentMachineKind(entry.serverConfig)}
                                className="size-4"
                              />
                              <span className="min-w-0">
                                <span className="block truncate" dir={textDirection(entry.label)}>
                                  {entry.label}
                                </span>
                                {secondary ? (
                                  <span className="block max-w-72 truncate text-xs text-muted-foreground">
                                    {secondary}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectPopup>
                  </Select>
                )}
              </Field>
            ) : null}
            <Field
              id="scheduled-task-project"
              label={gt`Project`}
              help={
                projects.length === 0
                  ? gt`No project is available here. Add one under Workspace first.`
                  : undefined
              }
              error={errorFor("project")}
            >
              {(control) => (
                <Select
                  value={selectedProjectId}
                  onValueChange={(projectId) =>
                    update((current) => changeDraftProject(current, projectId ?? "", task))
                  }
                >
                  <SelectTrigger {...control}>
                    <SelectValue
                      placeholder={gt`Choose a project`}
                      dir={selectedProject ? textDirection(selectedProject.title) : undefined}
                    >
                      {selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} label={project.title}>
                        <span className="block truncate" dir={textDirection(project.title)}>
                          {project.title}
                        </span>
                        {allProjects.some(
                          (other) =>
                            other.title === project.title &&
                            (other.environmentId !== project.environmentId ||
                              other.id !== project.id),
                        ) ? (
                          <span className="block max-w-72 truncate text-xs text-muted-foreground">
                            {project.workspaceRoot}
                          </span>
                        ) : null}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            </Field>
            <ScheduledTaskDestination
              environmentId={environmentId}
              projectId={selectedProjectId}
              threadId={bound ? (draft.threadId as ThreadId) : null}
              threadMode={draft.threadMode}
              // Without thread modes there is no way back to a new thread each run, so stay read-only.
              disabled={saving || !connected || !offersThreadModes}
              onSelect={(threadId) => update((current) => ({ ...current, threadId }))}
              onThreadModeChange={
                offersThreadModes
                  ? (threadMode) =>
                      update((current) => ({
                        ...(threadMode === "new_thread" ? unbindDraftFromThread(current) : current),
                        threadMode,
                      }))
                  : undefined
              }
            />
            {offersSendMode && draft.threadMode === "continue" ? (
              <Field
                id="scheduled-task-send-mode"
                label={gt({ context: "how a scheduled task sends its prompt" })`Delivery`}
                help={messages(SCHEDULED_TASK_SEND_MODE_COPY[draft.sendMode].description)}
              >
                {(control) => (
                  <Select
                    value={draft.sendMode}
                    onValueChange={(value) =>
                      update((current) => ({
                        ...current,
                        sendMode: value as ScheduledTaskSendMode,
                      }))
                    }
                  >
                    <SelectTrigger {...control}>
                      <SelectValue>
                        {messages(SCHEDULED_TASK_SEND_MODE_COPY[draft.sendMode].label)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {SCHEDULED_TASK_SEND_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {messages(SCHEDULED_TASK_SEND_MODE_COPY[mode].label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
              </Field>
            ) : null}
            {/* A chosen conversation brings its workspace, unless a missing path keeps the task from saving. */}
            {bound && !errors.has("checkout") ? null : (
              <>
                <Field id="scheduled-task-workspace" label={gt`Workspace`}>
                  {(control) => (
                    <Select
                      value={draft.workspaceMode}
                      onValueChange={(value) =>
                        update((current) => ({
                          ...current,
                          workspaceMode: value as WorkspaceMode,
                        }))
                      }
                    >
                      <SelectTrigger {...control}>
                        <SelectValue>
                          {messages(WORKSPACE_MODE_LABELS[draft.workspaceMode])}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {(Object.keys(WORKSPACE_MODE_LABELS) as WorkspaceMode[]).map((mode) => (
                          <SelectItem key={mode} value={mode}>
                            {messages(WORKSPACE_MODE_LABELS[mode])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  )}
                </Field>
                {draft.workspaceMode === "worktree" ? (
                  <Field id="scheduled-task-base-ref" label={gt`Base branch`}>
                    {({ id }) => (
                      <WorktreeBaseBranchPicker
                        key={`${environmentId}:${selectedProjectId}`}
                        id={id}
                        environmentId={environmentId}
                        cwd={selectedProject?.workspaceRoot ?? null}
                        value={automaticBaseRefLoading ? "" : worktreeBaseRef}
                        onValueChange={(baseRef) => update((current) => ({ ...current, baseRef }))}
                        startFromOrigin={draft.startFromOrigin}
                        onStartFromOriginChange={(startFromOrigin) =>
                          update((current) => ({ ...current, startFromOrigin }))
                        }
                        disabled={saving || !connected}
                      />
                    )}
                  </Field>
                ) : null}
                {draft.workspaceMode === "existing_worktree" ? (
                  <Field
                    id="scheduled-task-checkout"
                    label={gt`Checkout path`}
                    help={gt`A folder on the environment's machine.`}
                    error={errorFor("checkout")}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        font="mono"
                        value={draft.existingWorktreePath}
                        placeholder="/path/to/checkout"
                        {...typed("checkout", (current, value) => ({
                          ...current,
                          existingWorktreePath: resolvePastedPath(
                            current.existingWorktreePath,
                            value,
                          ),
                        }))}
                      />
                    )}
                  </Field>
                ) : null}
              </>
            )}
          </FormSection>

          <FormSection title={gt`When it runs`}>
            <div
              className="mh-set-tools-field"
              data-invalid={errorFor("scheduleMode") === undefined ? undefined : ""}
            >
              <RadioGroup
                aria-label={gt`When it runs`}
                aria-describedby={
                  errorFor("scheduleMode") === undefined
                    ? undefined
                    : "scheduled-task-schedule-error"
                }
                value={draft.scheduleMode}
                onValueChange={(value) => chooseKind(value as ScheduleMode)}
              >
                <div className="mh-set-tools-kinds">
                  <ScheduleKind
                    value="fixed"
                    title={gt`Every day`}
                    note={gt`At one time, on the days you pick`}
                  />
                  {offersOnce || draft.scheduleMode === "once" ? (
                    <ScheduleKind
                      value="once"
                      title={gt({ context: "a task that runs one time" })`Once`}
                      note={gt`On one date`}
                    />
                  ) : null}
                  <ScheduleKind
                    value="interval"
                    title={gt`Every so often`}
                    note={gt`Again and again, minutes apart`}
                  />
                  <ScheduleKind
                    value="webhook"
                    title={gt`When a service calls`}
                    note={gt`Each request to its own URL`}
                    disabled={webhookDenial !== undefined && draft.scheduleMode !== "webhook"}
                  />
                </div>
              </RadioGroup>
              {errorFor("scheduleMode") === undefined ? null : (
                <p id="scheduled-task-schedule-error" className="mh-set-tools-error">
                  {errorFor("scheduleMode")}
                </p>
              )}
            </div>

            {webhookDenial !== undefined ? (
              <ManagedNotice>
                {draft.scheduleMode === "webhook"
                  ? gt`${{ webhookDenial }} Switch this task to a time or an interval, or turn it off, to save it.`
                  : webhookDenial}
              </ManagedNotice>
            ) : null}

            {draft.scheduleMode === "fixed" ? (
              <>
                <Field
                  id="scheduled-task-time"
                  label={gt`Time`}
                  help={
                    inline || runAtZone === undefined
                      ? undefined
                      : gt`In ${{ zone: runAtZone }}, where the environment runs.`
                  }
                  error={errorFor("timeOfDay")}
                >
                  {(control) => (
                    <Input
                      {...control}
                      type="time"
                      nativeInput
                      className="w-36"
                      value={draft.timeOfDay}
                      {...typed("timeOfDay", (current, timeOfDay) => ({ ...current, timeOfDay }))}
                    />
                  )}
                </Field>
                {inline && (
                  <ScheduleZone
                    value={draft.timeZone}
                    machine={tasksQuery.data?.timeZone}
                    onChange={(timeZone) => update((current) => ({ ...current, timeZone }))}
                  />
                )}
                <div className="mh-set-tools-field">
                  <span className="mh-set-tools-label" id="scheduled-task-days">
                    <T>Days</T>
                  </span>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    size="sm"
                    aria-labelledby="scheduled-task-days"
                    aria-describedby="scheduled-task-days-summary"
                    value={[...draft.weekdays].map(String)}
                    onValueChange={(values) => {
                      if (values.length === 0) return;
                      update((current) => ({ ...current, weekdays: new Set(values.map(Number)) }));
                    }}
                  >
                    {WEEKDAY_ORDER.map((day) => (
                      <Toggle
                        key={day}
                        value={String(day)}
                        aria-label={weekdayShortLabel(day, locale)}
                      >
                        {messages(WEEKDAY_SHORT[day])}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                  <p id="scheduled-task-days-summary" className="mh-set-tools-help">
                    <FixedScheduleSummary draft={draft} timeZone={timeZone} />
                  </p>
                </div>
              </>
            ) : draft.scheduleMode === "once" ? (
              <Field
                id="scheduled-task-run-at"
                label={gt`Date and time`}
                help={gt`In this computer's time zone.`}
                error={errorFor("runAt")}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="datetime-local"
                    nativeInput
                    className="w-56"
                    value={draft.runAt}
                    {...typed("runAt", (current, runAt) => ({ ...current, runAt }))}
                  />
                )}
              </Field>
            ) : draft.scheduleMode === "interval" ? (
              <Field
                id="scheduled-task-interval"
                label={gt`Minutes between runs`}
                help={
                  task?.schedule.type === "interval" &&
                  task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS
                    ? gt`This task still runs more than once a minute. Saving changes it to at least one minute.`
                    : undefined
                }
                error={errorFor("interval")}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    nativeInput
                    min={1}
                    step="any"
                    className="w-28"
                    value={draft.intervalMinutes}
                    {...typed("interval", (current, intervalMinutes) => ({
                      ...current,
                      intervalMinutes,
                    }))}
                  />
                )}
              </Field>
            ) : webhookRefused ? null : (
              // A disabled task still saves, so its fields stay reachable for fixing.
              <WebhookEndpointField environmentId={environmentId} task={liveTask} />
            )}

            {offersGateScripts && draft.scheduleMode !== "webhook" ? (
              <Field
                id="scheduled-task-gate"
                label={gt`Gate script`}
                help={gt`Optional. Runs before each scheduled run. The agent starts only if it exits 0.`}
              >
                {(control) => (
                  <Input
                    {...control}
                    font="mono"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- example shell command
                    placeholder='test -n "$(git status --porcelain)"'
                    value={draft.gateScript}
                    onChange={(event) => {
                      const gateScript = event.target.value;
                      update((current) => ({ ...current, gateScript }));
                    }}
                  />
                )}
              </Field>
            ) : null}

            <SwitchField
              id="scheduled-task-enabled"
              label={gt`Enabled`}
              help={gt`A paused task stays saved and does not run.`}
              checked={draft.enabled}
              onCheckedChange={(enabled) => update((current) => ({ ...current, enabled }))}
            />
          </FormSection>

          <FormSection title={gt`Model and permissions`}>
            <div
              className="mh-set-tools-field"
              data-invalid={errorFor("model") === undefined ? undefined : ""}
            >
              <span className="mh-set-tools-label" id="scheduled-task-model">
                {inline ? gt`Account and model` : gt`Model`}
              </span>
              {inline && missingAccount && !bound && (
                <p className="mh-set-tools-error" role="status">
                  {gt`The saved account is unavailable. Choose another account and model.`}
                </p>
              )}
              <div
                role="group"
                aria-labelledby="scheduled-task-model"
                aria-describedby={
                  errorFor("model") === undefined ? undefined : "scheduled-task-model-error"
                }
                className="mh-set-tools-model"
              >
                <ProviderModelPicker
                  environmentId={environmentId}
                  // The saved selection only seeds new threads; bound runs ignore it.
                  disabled={saving || !connected || bound}
                  activeInstanceId={shownInstanceId}
                  model={shownModel}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName="w-full max-w-full text-start sm:max-w-full"
                  onInstanceModelChange={(instanceId, model) => {
                    if (
                      instanceId === activeSelection?.instanceId &&
                      model === activeSelection.model
                    )
                      return;
                    update((current) => ({
                      ...current,
                      modelSelection: createModelSelection(instanceId, model),
                    }));
                  }}
                />
                {!bound && activeSelection && activeEntry ? (
                  <TraitsPicker
                    provider={activeEntry.driverKind}
                    models={activeEntry.models}
                    model={activeModel}
                    modelOptions={activeSelection.options ?? []}
                    allowPromptInjectedEffort={false}
                    includePlanAgent={selectsPlanAgent(activeSelection.options)}
                    disabled={saving || !connected}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(options) =>
                      update((current) => ({
                        ...current,
                        modelSelection: createModelSelection(
                          activeInstanceId,
                          activeModel,
                          options,
                        ),
                      }))
                    }
                  />
                ) : null}
              </div>
              {errorFor("model") === undefined ? null : (
                <p id="scheduled-task-model-error" className="mh-set-tools-error">
                  {errorFor("model")}
                </p>
              )}
            </div>
            <div className="mh-set-tools-field">
              <p className="mh-set-tools-label">
                <T>Permissions</T>
              </p>
              <p className="mh-set-tools-help">
                {bound
                  ? gt`Runs use the conversation's model and permissions.`
                  : gt`${{ mode: runtimeModeOption.label }}. ${{ description: runtimeModeOption.description }}`}
              </p>
            </div>
          </FormSection>

          {draft.scheduleMode === "webhook" && !webhookRefused ? (
            <Collapsible
              render={<div className="mh-set-tools-form-section" />}
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
            >
              <h3>
                <CollapsibleTrigger render={<button type="button" className="mh-set-fold" />}>
                  <ChevronRightIcon aria-hidden />
                  <T>Advanced</T>
                  {advancedOpen ? null : (
                    <span className="mh-set-fold-summary">
                      <T>Filters, repeated requests and signatures</T>
                    </span>
                  )}
                </CollapsibleTrigger>
              </h3>
              <CollapsiblePanel animate={false}>
                <div className="mh-set-tools-advanced">
                  <WebhookFilters
                    filters={draft.filters}
                    errorFor={errorFor}
                    onChange={(filters) => update((current) => ({ ...current, filters }))}
                    onEdit={startEditing}
                    onLeave={stopEditing}
                  />
                  <Field
                    id="scheduled-task-max-age"
                    label={gt`Skip requests older than`}
                    help={gt`In minutes. Leave blank to run every request.`}
                    error={errorFor("maxAge")}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        type="number"
                        nativeInput
                        min={1}
                        max={MAX_WEBHOOK_DELIVERY_AGE_MINUTES}
                        className="w-28"
                        value={draft.maxDeliveryAgeMinutes}
                        {...typed("maxAge", (current, maxDeliveryAgeMinutes) => ({
                          ...current,
                          maxDeliveryAgeMinutes,
                        }))}
                      />
                    )}
                  </Field>
                  <Field
                    id="scheduled-task-replay-key"
                    label={gt`Duplicate request key`}
                    help={gt`Requests with the same key run only once within 7 days. Leave blank to run them all.`}
                    error={errorFor("replayKey")}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        font="mono"
                        placeholder="{{headers.delivery-id}}"
                        value={draft.replayKey}
                        {...typed("replayKey", (current, replayKey) => ({ ...current, replayKey }))}
                      />
                    )}
                  </Field>
                  <Field
                    id="scheduled-task-coalesce-key"
                    label={gt`Combine key`}
                    help={gt`Requests with the same key wait and run once, with the latest one's content. Without a key each runs on its own.`}
                    error={errorFor("coalesceKey")}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        font="mono"
                        placeholder="{{body.id}}"
                        value={draft.coalesceKey}
                        {...typed("coalesceKey", (current, coalesceKey) => ({
                          ...current,
                          coalesceKey,
                        }))}
                      />
                    )}
                  </Field>
                  <Field
                    id="scheduled-task-coalesce-window"
                    label={gt`Combine for`}
                    help={gt`In seconds from the first request, 10 to 3600. 120 when blank.`}
                    error={errorFor("coalesceWindow")}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        type="number"
                        nativeInput
                        min={10}
                        max={3600}
                        placeholder="120"
                        className="w-28"
                        value={draft.coalesceWindowSeconds}
                        {...typed("coalesceWindow", (current, coalesceWindowSeconds) => ({
                          ...current,
                          coalesceWindowSeconds,
                        }))}
                      />
                    )}
                  </Field>
                  <SwitchField
                    id="scheduled-task-signature"
                    label={gt`Require signature`}
                    help={gt`Reject requests without a valid HMAC-SHA256 signature of the body.`}
                    checked={draft.signatureEnabled}
                    onCheckedChange={(signatureEnabled) =>
                      update((current) => ({ ...current, signatureEnabled }))
                    }
                  />
                  {draft.signatureEnabled ? (
                    <div className="mh-set-tools-pair mh-set-tools-nest">
                      <Field
                        id="scheduled-task-signature-header"
                        label={gt({ context: "the web request header that signs it" })`Header`}
                        error={errorFor("signatureHeader")}
                      >
                        {(control) => (
                          <Input
                            {...control}
                            font="mono"
                            value={draft.signatureHeader}
                            {...typed("signatureHeader", (current, signatureHeader) => ({
                              ...current,
                              signatureHeader,
                            }))}
                          />
                        )}
                      </Field>
                      <Field
                        id="scheduled-task-signature-prefix"
                        label={gt({ context: "text before a signature" })`Prefix`}
                      >
                        {(control) => (
                          <Input
                            {...control}
                            font="mono"
                            value={draft.signaturePrefix}
                            placeholder={gt`None`}
                            onChange={(event) => {
                              const signaturePrefix = event.target.value;
                              update((current) => ({ ...current, signaturePrefix }));
                            }}
                          />
                        )}
                      </Field>
                      <Field
                        id="scheduled-task-signature-encoding"
                        label={gt({ context: "how a signature is written" })`Encoding`}
                      >
                        {(control) => (
                          <Select
                            value={draft.signatureEncoding}
                            onValueChange={(value) =>
                              update((current) => ({
                                ...current,
                                signatureEncoding: value === "base64" ? "base64" : "hex",
                              }))
                            }
                          >
                            <SelectTrigger {...control}>
                              <SelectValue>{draft.signatureEncoding}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="hex">hex</SelectItem>
                              <SelectItem value="base64">base64</SelectItem>
                            </SelectPopup>
                          </Select>
                        )}
                      </Field>
                      <Field
                        id="scheduled-task-signature-secret"
                        label={gt({ context: "the shared key that signs requests" })`Secret`}
                        help={
                          hasStoredSecret ? gt`One is saved. Leave blank to keep it.` : undefined
                        }
                        error={errorFor("signatureSecret")}
                      >
                        {(control) => (
                          <Input
                            {...control}
                            type="password"
                            autoComplete="off"
                            value={draft.signatureSecret}
                            {...typed("signatureSecret", (current, signatureSecret) => ({
                              ...current,
                              signatureSecret,
                            }))}
                          />
                        )}
                      </Field>
                    </div>
                  ) : null}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          ) : null}
        </fieldset>
      </Panel>
      {inline ? (
        <div data-automation-save="">
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          {save}
        </div>
      ) : (
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
            <T>Cancel</T>
          </DialogClose>
          {save}
        </DialogFooter>
      )}
    </>
  );
}

/** The chosen days and time in words, so the two-letter buttons need no decoding. */
function FixedScheduleSummary({
  draft,
  timeZone,
}: {
  draft: DraftState;
  timeZone: string | undefined;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const schedule = scheduleFromDraft(draft);
  return schedule?.type === "fixed_time"
    ? scheduleLabel(schedule, timestampFormat, timeZone, undefined, messages, locale)
    : gt`Pick a time to see when it runs.`;
}
