/* oxlint-disable shadcn/no-unknown-classes -- Almanac.css owns the illustrated calendar and its page header. */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScheduledTask, ScheduledTaskRunSummary } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { ArrowLeft, Inbox, Laptop } from "lucide-react";
import { useRef, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useNowMinute } from "../../hooks/useNowMinute";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ScheduledTaskEditorForm } from "../settings/ScheduledTasksSettings";
import type { DraftState } from "../settings/scheduledTasksSettings.logic";
import { SettingsScopeProvider, useSettingsScope } from "../settings/SettingsScopeContext";
import { AutomationMenu, type AutomationControls } from "./AutomationMenu";
import { toastManager } from "../ui/toast";
import { AutomationEditor, AutomationList } from "./AutomationList";
import { almanacSelection, automationFilters } from "./Almanac.logic";
import { AlmanacInbox } from "./AlmanacInbox";
import { AlmanacIndex } from "./AlmanacIndex";
import { formatClockTime } from "./AlmanacIndex.logic";
import { AlmanacOverview } from "./AlmanacOverview";
import { useAlmanacPreferences } from "./AlmanacPreferences";
import { AlmanacRuns } from "./AlmanacRuns";
import { AlmanacSchedule } from "./AlmanacSchedule";
import type { AlmanacProps, AlmanacTask, AlmanacView } from "./AlmanacTypes";
import { AlmanacWebhook } from "./AlmanacWebhook";
import { useAlmanac } from "./useAlmanac";
import { useAlmanacEvidence } from "./useAlmanacEvidence";
import "../machines/AtlasNight.css";
import "./Almanac.css";
import "./AutomationList.css";

type Source = ReturnType<typeof useAlmanac>;
type Selection = NonNullable<ReturnType<typeof almanacSelection>>;

const viewNumber: Record<AlmanacView, number> = {
  overview: 1,
  schedule: 2,
  webhook: 3,
  inbox: 4,
  runs: 5,
};

function AlmanacHeader({
  page,
  onBack,
  remove,
}: {
  page: AlmanacProps;
  onBack: () => void;
  remove: () => void;
}) {
  const { selected: row, view, viewer, now, open } = page;
  const gt = useGT();
  const locale = useLocale();
  const isInbox = view === "inbox";
  const crumbs = {
    overview: gt`Today`,
    schedule: gt`Edit schedule`,
    inbox: gt`Needs you`,
    webhook: "",
    runs: gt`Runs`,
  };
  return (
    <header className="ap-top">
      <button className="alm-back" type="button" aria-label={gt`All automations`} onClick={onBack}>
        <ArrowLeft size={18} />
      </button>
      {isInbox ? (
        <span className="ap-crumbicon">
          <Inbox size={16} />
        </span>
      ) : (
        <span className={`ap-stamp ar-ap-st-${row.stamp}`} aria-hidden />
      )}
      <b className="ap-proj">{isInbox ? gt`Inbox` : row.project}</b>
      {!isInbox && (
        <>
          <span className="ap-sep">/</span>
          <button type="button" className="alm-name" onClick={() => open(row)}>
            {row.task.title}
          </button>
        </>
      )}
      {crumbs[view] && (
        <>
          <span className="ap-sep">/</span>
          <span className="ap-here">{crumbs[view]}</span>
        </>
      )}
      <span className="ap-grow" />
      <span className="ap-device">
        <Laptop size={14} />
        {viewer}
        <em>{gt`This device`}</em>
      </span>
      <time className="ap-clock" dateTime={new Date(now).toISOString()}>
        {formatClockTime(now, locale)}
      </time>
      <AutomationMenu row={row} page={page} remove={remove} />
    </header>
  );
}

function AlmanacWorkspace({
  source,
  selection,
  controls,
  onSaved,
}: {
  source: Source;
  selection: Selection;
  controls: AutomationControls;
  onSaved: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const gt = useGT();
  const { tasks, machines, refresh, deliveries, errors } = source;
  const { selected, view, run } = selection;
  const showCalendar = useSearch({
    from: "/_chat/automations",
    select: (search) => search.view === "overview" && !search.task,
  });
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const [draft, setDraft] = useState<ScheduledTask["schedule"] | null>(null);
  const [preferences, onPreferences] = useAlmanacPreferences();
  const evidence = useAlmanacEvidence(selected, run, refresh);
  const page: AlmanacProps = {
    ...controls,
    tasks,
    machines,
    selected,
    view,
    run,
    now,
    evidence,
    viewer: window.desktopBridge ? gt`Desktop` : gt`Web browser`,
    deliveries: deliveries.find((item) => item.row.key === selected.key)?.items ?? [],
    busy: controls.busy || evidence.busy,
  };
  const skipped = deliveries.flatMap(({ row, items }) =>
    items
      .filter((item) =>
        ["filtered", "duplicate", "coalesced", "disabled", "expired", "rate_limited"].includes(
          item.outcome,
        ),
      )
      .map((delivery) => ({ row, delivery })),
  );
  return (
    <div className="alm-layout" data-detail={!showCalendar}>
      <div className="alm-index">
        <AlmanacIndex {...page} draft={view === "schedule" ? draft : null} />
      </div>
      <section
        className={`ap-root ap-s${viewNumber[view]}`}
        key={`${view}:${selected.key}`}
        aria-label={gt`Automation details`}
      >
        <AlmanacHeader
          page={page}
          onBack={controls.back}
          remove={() => controls.remove(selected)}
        />
        {errors.length > 0 && (
          <div role="alert" className="alm-error">
            {errors.join(" · ")}{" "}
            <button type="button" onClick={refresh}>
              {gt`Try again`}
            </button>
          </div>
        )}
        {view === "overview" && <AlmanacOverview {...page} />}
        {view === "schedule" && <AlmanacSchedule {...page} onDraft={setDraft} onSaved={onSaved} />}
        {view === "webhook" && <AlmanacWebhook {...page} />}
        {view === "inbox" && (
          <AlmanacInbox
            {...page}
            preferences={preferences}
            onPreferences={onPreferences}
            skipped={skipped}
          />
        )}
        {view === "runs" && <AlmanacRuns {...page} />}
      </section>
    </div>
  );
}

export function AlmanacPage() {
  const search = useSearch({ from: "/_chat/automations" });
  const navigate = useNavigate();
  return (
    <SettingsScopeProvider
      search={automationFilters(search)}
      onChange={(next) => void navigate({ to: "/automations", search: next })}
    >
      <div className="alm-shell">
        <Automations />
      </div>
    </SettingsScopeProvider>
  );
}

function Automations() {
  const gt = useGT();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/automations" });
  const { search: filters, scope, environment } = useSettingsScope();
  const detail = Boolean(search.task || search.view || search.run);
  const source = useAlmanac(scope, detail && !search.editor);
  const { tasks, machines, refresh } = source;
  const targetMachine =
    search.machine ?? (search.editor === "edit" ? environment?.environmentId : undefined);
  const selection = almanacSelection(tasks, { ...search, environmentId: targetMachine });
  const creation =
    machines.find(
      (m) => m.canEdit && m.environmentId === (targetMachine ?? environment?.environmentId),
    ) ?? machines.find((m) => m.canEdit);
  const target = { ...filters, listMachine: filters.machine };
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "automation enabled",
  });
  const launch = useAtomCommand(serverEnvironment.runScheduledTaskNow, { label: "automation run" });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "automation delete",
  });

  const open = (row: AlmanacTask, next?: AlmanacView, run?: ScheduledTaskRunSummary) => {
    if (next === "schedule" && row.task.schedule.type !== "fixed_time") {
      if (row.canEdit) edit(row);
      return;
    }
    void navigate({
      to: "/automations",
      search: {
        ...target,
        machine: row.environmentId,
        task: row.task.id,
        view: next ?? (row.task.schedule.type === "webhook" ? "webhook" : "overview"),
        run: run?.runId,
      },
    });
  };
  const back = () => void navigate({ to: "/automations", search: filters, replace: true });
  const edit = (row: AlmanacTask) =>
    void navigate({
      to: "/automations",
      search: { ...target, machine: row.environmentId, task: row.task.id, editor: "edit" },
    });
  const act = async (row: AlmanacTask, kind: "run" | "toggle" | "delete") => {
    if (lock.current || (kind === "run" ? !row.canRun : !row.canEdit)) return;
    lock.current = true;
    setPending(true);
    const { environmentId, task } = row;
    const submit = async () => {
      if (kind !== "toggle") {
        const message =
          kind === "delete"
            ? gt`Delete "${{ title: task.title }}"? This cannot be undone.`
            : gt`Run "${{ title: task.title }}" now on ${{ machine: row.machine }} with ${{ agent: row.agent }}? This uses your provider account.`;
        const confirmed = await requestConfirmDialog(
          message,
          kind === "delete" ? { variant: "destructive" } : {},
        );
        if (!(confirmed ?? window.confirm(message))) return;
      }
      const result =
        kind === "run"
          ? await launch({ environmentId, input: { id: task.id } })
          : kind === "delete"
            ? await remove({ environmentId, input: { id: task.id } })
            : await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result))
          toastManager.add({
            type: "error",
            title: gt`Could not update automation`,
            description: String(squashAtomCommandFailure(result)),
          });
        return;
      }
      refresh();
      if (kind === "toggle")
        toastManager.add({
          type: "success",
          title: task.enabled ? gt`Automation paused` : gt`Automation resumed`,
          description: task.title,
        });
      if (kind === "delete" && detail) back();
      if (kind === "run") open(row, "runs");
    };
    await submit()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not update automation`,
          description: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        lock.current = false;
        setPending(false);
      });
  };
  // The example the next new automation starts from.
  const [example, setExample] = useState<Partial<DraftState>>();
  const create = (template?: Partial<DraftState>) => {
    if (!creation) return;
    setExample(template);
    void navigate({
      to: "/automations",
      search: { ...target, machine: creation.environmentId, editor: "new" },
    });
  };
  const controls: AutomationControls = {
    back,
    open,
    refresh,
    busy: pending,
    onNew: () => create(),
    onAdvanced: edit,
    remove: (row) => void act(row, "delete"),
    onToggle: (row) => void act(row, "toggle"),
    onRun: (row) => void act(row, "run"),
    onThread: (row, run) => {
      const threadId = run ? run.threadId : (row.latest?.threadId ?? row.task.threadId);
      if (!threadId || (run && run.taskId !== row.task.id)) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(row.environmentId, threadId)),
      });
    },
  };
  const onSaved = (environmentId: EnvironmentId, task: ScheduledTask) => {
    refresh();
    toastManager.add({ type: "success", title: gt`Automation saved` });
    if (search.editor) {
      void navigate({ to: "/automations", search: filters, replace: true });
    } else {
      void navigate({
        to: "/automations",
        search: {
          ...target,
          machine: environmentId,
          task: task.id,
          view: task.schedule.type === "webhook" ? "webhook" : "overview",
        },
      });
    }
  };

  // Keep a mounted draft bound to its original machine across disconnects and live updates.
  const [draft, setDraft] = useState<{
    key: string;
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
    template?: Partial<DraftState> | undefined;
  } | null>(null);
  const key = JSON.stringify([search.editor, search.machine, search.task, filters]);
  const row = search.task ? selection?.selected : undefined;
  if (draft && draft.key !== key) setDraft(null);
  if (!draft && search.editor === "edit" && row?.canEdit) {
    setDraft({ key, environmentId: row.environmentId, task: row.task });
  }
  if (
    !draft &&
    search.editor === "new" &&
    !search.task &&
    creation &&
    creation.environmentId === search.machine
  ) {
    setDraft({ key, environmentId: creation.environmentId, task: null, template: example });
  }

  if (draft?.key === key) {
    return (
      <AutomationEditor
        key={key}
        source={source}
        row={row?.environmentId === draft.environmentId ? row : undefined}
        task={draft.task}
        controls={controls}
      >
        {(saving, onSavingChange) => (
          <ScheduledTaskEditorForm
            inline
            initialEnvironmentId={draft.environmentId}
            task={draft.task}
            template={draft.template}
            saving={saving}
            onSavingChange={onSavingChange}
            onSaved={onSaved}
            onClose={back}
          />
        )}
      </AutomationEditor>
    );
  }
  if (detail && selection && (!search.editor || (row && !row.canEdit))) {
    return (
      <AlmanacWorkspace
        source={source}
        selection={selection}
        controls={controls}
        onSaved={onSaved}
      />
    );
  }
  return (
    <AutomationList
      source={source}
      controls={controls}
      canCreate={Boolean(creation)}
      onUseExample={create}
      unavailable={detail || Boolean(search.editor)}
    />
  );
}
