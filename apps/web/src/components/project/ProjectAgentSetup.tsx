import type { ProjectAgentSetupItem, ProjectAgentSetupSnapshot } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { projectToolsEnvironment } from "~/state/projectTools";
import { useEnvironmentQuery } from "~/state/query";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

type SetupProps = {
  project: SidebarProjectGroupMember;
  settingsKey: string;
};

function SetupSettings({ project, settingsKey }: SetupProps) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <div
      role="group"
      aria-label={gt`Open settings`}
      className="flex flex-wrap items-center gap-1.5"
    >
      <span className="me-1 text-xs text-muted-foreground">{gt`Settings`}</span>
      {(["global", "project"] as const).map((scope) => {
        const search = {
          machine: project.environmentId,
          ...(scope === "project"
            ? { project: settingsKey, checkout: project.physicalProjectKey }
            : {}),
        };
        return (
          <Menu key={scope}>
            <MenuTrigger render={<Button variant="outline" size="xs" />}>
              {scope === "project" ? gt`This project` : gt`Global`}
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => void navigate({ to: "/settings/instructions", search })}>
                {gt`Agents`}
              </MenuItem>
              <MenuItem onClick={() => void navigate({ to: "/settings/tools", search })}>
                {gt`Tools & MCP`}
              </MenuItem>
              <MenuItem onClick={() => void navigate({ to: "/settings/providers", search })}>
                {gt`Providers & models`}
              </MenuItem>
              <MenuItem onClick={() => void navigate({ to: "/settings/knowledge", search })}>
                {gt`Knowledge`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        );
      })}
    </div>
  );
}

function ContextInsights({ setup }: { setup: ProjectAgentSetupSnapshot }) {
  const gt = useGT();
  const { context } = setup;
  const unknown = setup.mcpServers.some((server) => server.tokens === null);
  const rows = [
    [gt`Instructions & rules`, context.instructions],
    [gt`MCP tool schemas`, context.tools],
    [gt`Skill descriptions`, context.skills],
    [gt`System instructions`, context.system],
    [gt`Knowledge map`, context.knowledgeMap],
  ] as const;
  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{gt`Context Insights`}</h3>
        <span className="font-medium tabular-nums">
          {gt`≈ ${{ total: context.total.toLocaleString() }} tokens`}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {gt`Estimated context before your first message.`}
      </p>
      <dl className="my-3 grid gap-2 text-xs">
        {rows.map(([label, tokens]) => (
          <div key={label} className="flex items-center justify-between gap-3">
            <dt>{label}</dt>
            <dd className="flex w-1/2 items-center justify-end gap-2 tabular-nums">
              <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-primary/75"
                  style={{ width: `${(tokens / Math.max(context.total, 1)) * 100}%` }}
                />
              </span>
              <span className="min-w-14 text-end">{tokens.toLocaleString()}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-1 text-xs leading-relaxed text-muted-foreground">
        {context.knowledgeBudget > 0 && (
          <p>{gt`Knowledge has a budget of ${{ budget: context.knowledgeBudget.toLocaleString() }} tokens.`}</p>
        )}
        <p>
          {gt`Providers may load tool schemas later.`}{" "}
          {unknown && gt`The total excludes unknown server costs.`}
        </p>
      </div>
    </section>
  );
}

function SetupPermissions({ setup }: { setup: ProjectAgentSetupSnapshot }) {
  const gt = useGT();
  const resolve = useMessages();
  const { permissions, problems } = setup;
  const rows = [
    [
      gt`Default mode`,
      resolve(runtimeModeConfig[permissions.runtimeMode].label),
      permissions.runtimeScope,
    ],
    [gt`Browser access`, permissions.browser ? gt`On` : gt`Off`, permissions.browserScope],
    [gt`Device access`, permissions.device ? gt`On` : gt`Off`, permissions.deviceScope],
  ] as const;
  return (
    <section>
      <h3 className="font-semibold">{gt`Effective permissions`}</h3>
      <dl className="mt-2 divide-y divide-border text-xs">
        {rows.map(([label, value, scope]) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <dt>{label}</dt>
            <dd className="flex flex-wrap items-center gap-2 font-medium">
              {value}
              <span className="min-w-16 text-end font-normal text-muted-foreground">
                {scope === "project" ? gt`This project` : gt`Global`}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      {problems.length > 0 && (
        <div className="mt-2 rounded-lg bg-warning/10 p-3 text-xs text-warning-foreground">
          <h4 className="flex items-center gap-2 font-medium">
            <TriangleAlertIcon aria-hidden className="size-4" />
            {gt`Needs attention`}
          </h4>
          <ul className="mt-1 grid list-disc gap-1 ps-5 wrap-anywhere">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function SetupItems({ title, items }: { title: string; items: readonly ProjectAgentSetupItem[] }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const sorted = items.toSorted(
    (a, b) =>
      Number(b.status === "error") - Number(a.status === "error") ||
      (b.tokens ?? -1) - (a.tokens ?? -1),
  );
  const labels = {
    enabled: gt`Enabled`,
    disabled: gt`Disabled`,
    detected: gt`Detected`,
    error: gt`Error`,
  };
  const limit = 4;
  return (
    <section className="min-w-0 border-t border-border pt-4">
      <h3 className="flex items-center gap-2 font-semibold">
        {title} <Badge variant="chip">{items.length}</Badge>
      </h3>
      {items.length === 0 && <p className="mt-2 text-xs text-muted-foreground">{gt`None found`}</p>}
      <ul className="mt-1 divide-y divide-border">
        {(expanded ? sorted : sorted.slice(0, limit)).map((item) => (
          <li key={item.name} className="grid gap-1 py-2.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <bdi className="font-medium wrap-anywhere">{item.name}</bdi>
              <Badge
                variant={
                  item.status === "error" ? "error" : item.status === "enabled" ? "success" : "chip"
                }
              >
                {labels[item.status]}
              </Badge>
            </div>
            <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 text-muted-foreground">
              <span>
                {item.scope === "project" ? gt`This project` : gt`Global`} ·{" "}
                {item.source === "managed" ? gt`Managed` : gt`Read-only`}
                {item.toolCount !== undefined && (
                  <>
                    {" "}
                    · {gt`Tools`} {item.toolCount}
                  </>
                )}
              </span>
              <span className="tabular-nums">
                {item.tokens === null
                  ? gt`Cost unknown`
                  : gt`≈ ${{ cost: item.tokens.toLocaleString() }} tokens`}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <Button
          variant="ghost-muted"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show all ${{ count: items.length }}`}
        </Button>
      )}
    </section>
  );
}

export function ProjectAgentSetup({ project, settingsKey }: SetupProps) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    projectToolsEnvironment.setup({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
  const setup = query.data;
  return (
    <section className="grid min-w-0 gap-5 text-sm" aria-label={gt`Agent Setup`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">{gt`Agent Setup`}</h2>
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={query.isPending}
            onClick={query.refresh}
          >
            <RefreshCwIcon aria-hidden />
            {query.isPending ? gt`Refreshing…` : gt`Refresh`}
          </Button>
        </div>
        <SetupSettings project={project} settingsKey={settingsKey} />
      </header>
      {query.error || (setup && setup.projectId !== project.id) ? (
        <p role="alert" className="wrap-anywhere text-destructive-foreground">
          {query.error ?? gt`Couldn’t load setup for this project. Refresh to try again.`}
        </p>
      ) : !setup ? (
        <p role="status">{gt`Reading agent setup…`}</p>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))] gap-6">
            <ContextInsights setup={setup} />
            <SetupPermissions setup={setup} />
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Edit managed entries in codeQomposer Settings. Detected provider files are read-only here. Providers decide which rules and skills to load.`}
          </p>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-5">
            <SetupItems title={gt`Instructions`} items={setup.instructions} />
            <SetupItems title={gt`MCP servers`} items={setup.mcpServers} />
            <SetupItems title={gt`Skills`} items={setup.skills} />
          </div>
        </>
      )}
    </section>
  );
}
