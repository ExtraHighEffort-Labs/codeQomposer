import { connectionRouteId } from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { MachineHandoff } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import {
  ArrowLeft,
  Bot,
  Cable,
  Eye,
  Files,
  GitBranch,
  Laptop,
  Monitor,
  MonitorOff,
  Plus,
  Server,
  Settings2,
  SquareTerminal,
} from "lucide-react";
import { useState } from "react";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePreparedConnection } from "../../state/session";
import { useThreadForPlan } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { useWorkspaceDestination } from "../sidebar/useWorkspaceNavigation";
import { SidebarInset } from "../ui/sidebar";
import type { HarborArrival } from "./Harbor.logic";
import { Harbor } from "./Harbor";
import { HarborInbox } from "./HarborInbox";
import { isMachineWorkspace, machineDestination, type MachineSearch } from "./machineNavigation";
import { MachineMap } from "./MachineMap";
import { MachinePairing } from "./MachinePairing";
import { MachineRoutes } from "./MachineRoutes";
import { probeKey } from "./MachineRoutes.logic";
import { MachineWorkspace } from "./MachineWorkspace";
import { MachineWorkDeck } from "./MachineWorkDeck";
import type {
  ActiveRouteCheck,
  Machine,
  MachineProps,
  MachineView,
  MachineWorkspaceProps,
} from "./types";
import { useMachines } from "./useMachines";
import "./AtlasNight.css";
import "./MachinesPage.css";

function MachineHeader({
  view,
  machine,
  machines,
  onSelect,
  onView,
  onSettings,
  onReceive,
}: MachineProps & { view: MachineView; onReceive: (item: MachineHandoff) => void }) {
  const gt = useGT();
  return (
    <header data-mc-header="">
      <nav data-mc-switch="" aria-label={gt`Select a machine`}>
        {machines.map((host) => {
          const Icon = !host.connected
            ? MonitorOff
            : host.kind === "laptop"
              ? Laptop
              : host.kind === "server" || host.kind === "wsl"
                ? Server
                : Monitor;
          return (
            <button
              type="button"
              key={host.id}
              aria-pressed={host.id === machine.id}
              onClick={() => onSelect(host.id)}
            >
              <Icon size={15} aria-hidden />
              <strong>{host.label}</strong>
              <small data-online={host.connected}>
                {host.connected
                  ? host.route
                  : !host.environment.entry.enabled
                    ? gt`Switched off`
                    : gt`Offline`}
              </small>
            </button>
          );
        })}
        <button type="button" aria-label={gt`Pair a machine`} onClick={() => onView("pair")}>
          <Plus size={16} aria-hidden />
        </button>
      </nav>
      <nav data-mc-modes="" aria-label={gt`Machine views`}>
        {(
          [
            ["map", gt`Map`],
            ["routes", gt`Routes`],
            ["access", gt`Access`],
          ] as const
        ).map(([key, title]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => onView(key)}>
            {title}
          </button>
        ))}
      </nav>
      {machine.connected && (
        <HarborInbox key={machine.id} machine={machine} onReceive={onReceive} />
      )}
      <button
        type="button"
        data-mc-config=""
        aria-label={gt`Connection settings`}
        onClick={() => onSettings("connections")}
      >
        <Settings2 size={16} aria-hidden />
      </button>
    </header>
  );
}

function Workspace(props: MachineWorkspaceProps & { readonly check: ActiveRouteCheck | null }) {
  const gt = useGT();
  const { machine, thread, project, threadRef, tool, onTool, onView, onOpenProject, check } = props;
  const prepared = usePreparedConnection(machine.id);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const routeLabel = !machine.connected
    ? gt`Offline`
    : check &&
        now - check.checkedAtMs < 5 * 60_000 &&
        Option.isSome(prepared) &&
        check.key === probeKey(machine.id, connectionRouteId(prepared.value.target))
      ? `${machine.route} · ${check.latencyMs} ms`
      : machine.route;
  useThreadForPlan(threadRef, (projection) => projection !== null);
  return (
    <>
      <header data-mc-header="" data-mc-work="">
        <button type="button" aria-label={gt`Back to machines`} onClick={() => onView("map")}>
          <ArrowLeft size={18} aria-hidden />
        </button>
        <div data-mc-project="">
          <h1>{project.title}</h1>
          <select
            value={thread.id}
            aria-label={gt`Project and conversation on ${{ host: machine.label }}`}
            onChange={(event) => {
              const selected = machine.threads.find(
                (candidate) => candidate.id === event.currentTarget.value,
              );
              const owner = machine.projects.find((p) => p.id === selected?.projectId);
              if (owner && selected) onOpenProject(owner, selected);
            }}
          >
            {machine.projects.map((p) => (
              <optgroup label={p.title} key={p.id}>
                {machine.threads
                  .filter((t) => t.projectId === p.id)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
        {thread.branch ? (
          <span data-mc-branch="">
            <GitBranch size={14} aria-hidden />
            {thread.branch}
          </span>
        ) : null}
        <button type="button" data-mc-host="" onClick={() => onView("routes")}>
          <Monitor size={15} aria-hidden />
          {machine.label}
        </button>
        <nav data-mc-modes="" aria-label={gt`Workspace tools`}>
          {(
            [
              ["files", Files, gt`Files`],
              ["terminal", SquareTerminal, gt`Terminal`],
              ["preview", Monitor, gt`Preview`],
              ["agent", Bot, gt`Agent`],
            ] as const
          ).map(([key, Icon, title]) => (
            <button type="button" key={key} aria-pressed={tool === key} onClick={() => onTool(key)}>
              <Icon size={14} aria-hidden />
              {title}
            </button>
          ))}
        </nav>
        <button type="button" data-mc-viewer="" onClick={() => onView("harbor")}>
          <Eye size={15} aria-hidden />
          {gt`Host workspace`}
        </button>
        <button type="button" data-mc-route="" onClick={() => onView("routes")}>
          <Cable size={14} aria-hidden />
          {routeLabel}
        </button>
      </header>
      <MachineWorkspace {...props} routeLabel={routeLabel} />
      <MachineWorkDeck {...props} />
    </>
  );
}

// Only a reference crosses browser history. File and preview details stay in this window.
let latestArrival: HarborArrival | null = null;

function MachineContent({ search }: { search: MachineSearch }) {
  const gt = useGT();
  const arrivalId = useLocation({ select: (location) => location.state.machineArrivalId });
  const navigate = useNavigate();
  const go = useWorkspaceDestination();
  const newThread = useNewThreadHandler();
  const { machines, primary, ready } = useMachines();
  const [routeTarget, setRouteTarget] = useState<Machine["id"] | null | undefined>(undefined);
  const [routeCheck, setRouteCheck] = useState<ActiveRouteCheck | null>(null);
  const arrival = latestArrival?.id === arrivalId ? latestArrival : null;
  const [error, setError] = useState<string | null>(null);
  const view = search.view ?? "map";
  const machine = search.machine
    ? machines.find((m) => m.id === search.machine)
    : isMachineWorkspace(view)
      ? undefined
      : (primary ?? machines[0]);
  if (view === "pair") {
    return (
      <>
        <header data-mc-header="">
          <Cable size={15} aria-hidden />
          {gt`Pairing`}
        </header>
        <MachinePairing
          onView={() =>
            void navigate({
              to: "/settings/connections",
              ...machineDestination(search, search.machine, undefined, arrivalId),
              replace: true,
            })
          }
          onPaired={(id) =>
            void navigate({
              to: "/settings/connections",
              ...machineDestination(search, id, "routes", arrivalId),
              replace: true,
            })
          }
        />
      </>
    );
  }
  if (!machine)
    return (
      <section data-mc-empty="">
        <MonitorOff size={32} aria-hidden />
        <h1>
          {!ready
            ? gt`Loading machines…`
            : search.machine
              ? gt`This machine is unavailable`
              : gt`No machines connected`}
        </h1>
        {ready && (
          <button
            type="button"
            data-mc-button="primary"
            onClick={() =>
              void navigate({
                to: "/settings/connections",
                search: { machine: undefined, project: undefined, checkout: undefined },
              })
            }
          >
            {gt`Connections`}
          </button>
        )}
      </section>
    );
  const props: MachineProps = {
    machines,
    primary,
    machine,
    onSelect: (id) =>
      void navigate({
        to: "/settings/connections",
        ...machineDestination(search, id, isMachineWorkspace(view) ? "map" : view, arrivalId),
      }),
    onView: (next) =>
      void navigate({
        to: isMachineWorkspace(next) ? "/machines" : "/settings/connections",
        ...machineDestination(search, machine.id, next, arrivalId),
      }),
    onSettings: (next) =>
      void navigate({
        to: "/settings/connections",
        ...machineDestination(
          search,
          machine.id,
          next === "access" ? "access" : undefined,
          arrivalId,
        ),
        hash: next === "connections" ? "selected-host" : "",
      }),
    onAddRoute: (target) => {
      setError(null);
      setRouteTarget(target?.id ?? null);
    },
    onOpenProject: (project, selected) => {
      if (
        project.environmentId !== machine.id ||
        !machine.projects.some((p) => p.id === project.id)
      )
        return;
      const thread = machine.threads.find(
        (t) =>
          t.environmentId === machine.id &&
          t.projectId === project.id &&
          (!selected || selected.id === t.id),
      );
      if (!thread) {
        if (!selected && machine.connected) void newThread(scopeProjectRef(machine.id, project.id));
        return;
      }
      void navigate({
        to: "/machines",
        search: {
          machine: machine.id,
          workspaceProject: project.id,
          thread: thread.id,
          view: view === "workspace" ? "workspace" : "harbor",
          tool: search.tool ?? "files",
        },
      });
    },
  };
  const onReceive = (item: MachineHandoff) => {
    const { projectId, threadId, file, previewTabId, sentAtMs, id, tool } = item;
    // Catch up against the host clock, even if the sending device has clock skew.
    latestArrival = {
      environmentId: machine.id,
      projectId,
      threadId,
      file,
      previewTabId,
      sinceMs: sentAtMs,
      id,
    };
    void navigate({
      to: "/machines",
      state: { machineArrivalId: id },
      search: {
        machine: machine.id,
        workspaceProject: projectId,
        thread: threadId,
        view: "harbor",
        tool,
      },
    });
  };
  const target = routeTarget === null ? null : machines.find((m) => m.id === routeTarget);
  const dialog = target !== undefined && (
    <AddEnvironmentDialog
      open
      hideTrigger
      routeTarget={target?.environment ?? null}
      savedEnvironments={machines.filter((m) => !m.primary).map((m) => m.environment)}
      error={error}
      onErrorChange={setError}
      onOpenChange={(open) => {
        if (!open) setRouteTarget(undefined);
      }}
    />
  );
  if (
    view === "routes" &&
    !machine.environment.entry.enabled &&
    machine.environment.connection.phase !== "unsupported"
  ) {
    return (
      <>
        <MachineHeader {...props} view={view} onReceive={onReceive} />
        <section data-mc-empty="">
          <h2>{gt`${{ host: machine.label }} is switched off on this device.`}</h2>
          <button
            type="button"
            data-mc-button="primary"
            onClick={() => props.onSettings("connections")}
          >
            {gt`Manage saved machines`}
          </button>
        </section>
      </>
    );
  }
  if (view === "workspace" || view === "harbor") {
    const project = machine.projects.find(
      (p) => p.id === search.workspaceProject && p.environmentId === machine.id,
    );
    const thread = machine.threads.find(
      (t) =>
        t.id === search.thread && t.environmentId === machine.id && t.projectId === project?.id,
    );
    if (!project || !thread)
      return (
        <section data-mc-empty="">
          <h1>{gt`This conversation is unavailable on ${{ machine: machine.label }}`}</h1>
          <button type="button" data-mc-button="primary" onClick={() => props.onView("map")}>
            {gt`Back to machines`}
          </button>
        </section>
      );
    const threadRef = scopeThreadRef(machine.id, thread.id);
    const workspace: MachineWorkspaceProps = {
      ...props,
      project,
      thread,
      threadRef,
      tool: search.tool ?? (view === "harbor" ? "files" : "preview"),
      onTool: (tool) =>
        void navigate({ to: "/machines", state: true, search: { ...search, tool } }),
      onChat: (tool) => {
        if (tool === "files")
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
        else go(tool === "preview" || tool === "terminal" ? tool : "chat", threadRef);
      },
    };
    const incoming =
      arrival?.environmentId === machine.id &&
      arrival.threadId === thread.id &&
      arrival.projectId === project.id
        ? arrival
        : null;
    const key = JSON.stringify([machine.id, thread.id, incoming?.id]);
    return (
      <>
        {view === "harbor" || !machine.connected ? (
          <Harbor key={key} {...workspace} arrival={incoming} onReceive={onReceive} />
        ) : (
          <Workspace {...workspace} key={key} check={routeCheck} />
        )}
        {dialog}
      </>
    );
  }
  return (
    <>
      <MachineHeader {...props} view={view} onReceive={onReceive} />
      {view === "routes" ? (
        <MachineRoutes {...props} key={machine.id} onActiveCheck={setRouteCheck} />
      ) : (
        <MachineMap {...props} />
      )}
      {dialog}
    </>
  );
}

export function MachinesPage({ search }: { search: MachineSearch }) {
  const workspace = isMachineWorkspace(search.view);
  const content = (
    <div data-machines="" data-connection-detail={!workspace || undefined}>
      <div data-mc-layout="">
        <MachineContent search={search} />
      </div>
    </div>
  );
  return workspace ? (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {content}
    </SidebarInset>
  ) : (
    content
  );
}
