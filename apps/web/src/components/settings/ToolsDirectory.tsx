import type { ToolGuideServer } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { ArrowLeft, ArrowUpRight, CircleCheck, KeyRound, RotateCw, Unplug } from "lucide-react";
import { useRef, useState } from "react";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { GuideToolIcon } from "../toolGuide/GuideArt";
import { filterServers, filterTools } from "../toolGuide/GuideDirectory.logic";
import type { useGuideTools } from "../toolGuide/useGuideTools";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { ToolsInspector } from "./ToolsInspector";
import type { ToolSource } from "./toolConversations.logic";

export type ToolsInventory = ReturnType<typeof useGuideTools>;

function ServerStatus({ server }: { server: ToolGuideServer }) {
  const gt = useGT();
  const connected = server.status === "connected";
  const auth = server.status === "auth";
  const Icon = connected ? CircleCheck : auth ? KeyRound : Unplug;
  return (
    <span
      className={
        connected ? "text-success-foreground" : auth ? "text-you-text" : "text-muted-foreground"
      }
    >
      <span className="flex items-center gap-1.5 text-xs font-medium">
        <Icon size={14} aria-hidden />
        {connected ? gt`Connected` : auth ? gt`Needs sign-in` : gt`Unavailable`}
      </span>
    </span>
  );
}

function ServerMark({ server }: { server: ToolGuideServer }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-muted text-foreground">
      <GuideToolIcon name={server.name} size={22} />
    </span>
  );
}

type Filter = "all" | "connected" | "attention";

export function ToolsDirectory({ tools, source }: { tools: ToolsInventory; source: ToolSource }) {
  const gt = useGT();
  const { entries } = useProjectModelChoices(source.shell.environmentId, source.shell.projectId);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [inspectId, setInspectId] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = tools.server?.id === inspectId ? tools.server : null;
  const matches = filterServers(tools.servers, "all", query);
  const connected = matches.filter((item) => item.status === "connected");
  const attention = matches.filter((item) => item.status !== "connected");
  const groups = [
    { label: gt`Connected`, servers: connected, show: filter !== "attention" },
    { label: gt`Needs attention`, servers: attention, show: filter !== "connected" },
  ].filter((group) => group.show && group.servers.length > 0);
  const total = (server: ToolGuideServer) =>
    gt`${plural(
      { count: server.tools.length },
      {
        one: part`${n} tool`,
        other: part`${n} tools`,
      },
    )}`;
  function ownership(server: ToolGuideServer) {
    if (server.managed) return gt`Project permissions`;
    const owner = entries.find((entry) =>
      server.id.startsWith(`provider:${encodeURIComponent(entry.instanceId)}:`),
    );
    return owner ? gt`Managed by ${{ provider: owner.displayName }}` : gt`Managed by provider`;
  }
  function inspect(server: ToolGuideServer) {
    if (tools.busy || tools.changes.size) return;
    tools.selectServer(server.id);
    if (tools.configure && server.id !== inspectId) tools.setConfigure(false);
    setInspectId(server.id);
    queueMicrotask(() => heading.current?.focus());
  }
  function back() {
    if (
      tools.busy ||
      (tools.changes.size && !window.confirm(gt`Discard your unsaved tool permissions?`))
    )
      return;
    tools.setConfigure(false);
    setInspectId(null);
    queueMicrotask(() => (cards.current.get(inspectId ?? "") ?? searchRef.current)?.focus());
  }
  return (
    <div className="@container grid min-w-0 gap-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {inspectId ? (
          <Button size="sm" variant="ghost" onClick={back} disabled={tools.busy}>
            <ArrowLeft aria-hidden />
            {gt`All integrations`}
          </Button>
        ) : null}
        <div className={inspectId ? "hidden @3xl:contents" : "contents"}>
          <div className="min-w-0 flex-[1_1_14rem]">
            <Input
              type="search"
              ref={searchRef}
              value={query}
              aria-label={gt`Search integrations and tools`}
              placeholder={gt`Search integrations and tools…`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <ToggleGroup
            aria-label={gt`Connection status`}
            size="segmented-multiline"
            value={[filter]}
            onValueChange={([next]) => {
              if (next === "all" || next === "connected" || next === "attention") setFilter(next);
            }}
          >
            <ToggleGroupItem value="all">{gt`All`}</ToggleGroupItem>
            <ToggleGroupItem value="connected">{gt`Connected`}</ToggleGroupItem>
            <ToggleGroupItem value="attention">{gt`Needs attention`}</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={gt`Refresh integrations`}
          title={gt`Refresh integrations`}
          onClick={tools.refresh}
          disabled={tools.busy}
        >
          <RotateCw aria-hidden />
        </Button>
      </div>
      <div
        className={
          inspectId
            ? "grid min-w-0 overflow-hidden rounded-xl border border-border bg-card @3xl:grid-cols-[minmax(11rem,26%)_minmax(0,1fr)]"
            : "min-w-0"
        }
      >
        <div
          className={
            inspectId
              ? "hidden min-w-0 border-e border-border bg-sidebar p-3 @3xl:block"
              : "grid gap-6"
          }
        >
          {groups.map((group) => (
            <section key={group.label} className="grid min-w-0 gap-3">
              <h2
                className={
                  inspectId
                    ? "px-2 pt-3 text-xs font-semibold text-muted-foreground"
                    : "flex items-center gap-2 font-(family-name:--set-display) text-xl font-semibold tracking-tight"
                }
              >
                {group.label}{" "}
                <span className="rounded-md bg-muted px-1.5 py-0.5 font-sans text-xs text-muted-foreground">
                  {group.servers.length}
                </span>
              </h2>
              <div
                className={
                  inspectId
                    ? "grid min-w-0 gap-1"
                    : "grid min-w-0 gap-3 @md:grid-cols-2 @3xl:grid-cols-3"
                }
              >
                {group.servers.map((server) =>
                  inspectId ? (
                    <button
                      key={server.id}
                      type="button"
                      aria-current={server.id === inspectId || undefined}
                      disabled={tools.busy || !!tools.changes.size}
                      onClick={() => inspect(server)}
                      className="flex min-h-10 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default aria-current:bg-accent aria-current:font-semibold aria-current:text-accent-foreground"
                    >
                      <GuideToolIcon name={server.name} size={17} />
                      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                        {server.name}
                        {!server.managed ? (
                          <span className="text-xs font-normal text-muted-foreground">
                            {ownership(server)}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  ) : (
                    <button
                      key={server.id}
                      type="button"
                      ref={(node) => {
                        if (node) cards.current.set(server.id, node);
                        else cards.current.delete(server.id);
                      }}
                      onClick={() => inspect(server)}
                      className="flex min-w-0 cursor-pointer flex-col gap-3 rounded-xl border border-border bg-card px-4 pt-4 text-start hover:border-primary/60 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="flex w-full items-start justify-between">
                        <ServerMark server={server} />
                        <ArrowUpRight size={16} className="text-muted-foreground" aria-hidden />
                      </span>
                      <span className="grid w-full gap-1 wrap-anywhere">
                        <strong className="text-base font-semibold tracking-tight">
                          {server.name}
                        </strong>
                        <span className="text-xs text-muted-foreground">
                          {[ownership(server), server.account].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className="mt-auto flex min-h-10 w-full flex-wrap items-center justify-between gap-2 border-t border-border py-2 text-xs text-muted-foreground">
                        <ServerStatus server={server} />
                        <span>{total(server)}</span>
                      </span>
                    </button>
                  ),
                )}
              </div>
            </section>
          ))}
          {!groups.length ? (
            <p role="status" className="p-2 text-muted-foreground">
              {gt`No matching integrations.`}
            </p>
          ) : null}
        </div>
        {selected ? (
          <section className="grid min-w-0 content-start gap-4 p-4 @xl:p-5">
            <div className="flex flex-wrap items-center gap-3">
              <ServerMark server={selected} />
              <div className="min-w-0 flex-1 wrap-anywhere">
                <h2
                  ref={heading}
                  tabIndex={-1}
                  className="font-(family-name:--set-display) text-2xl font-semibold tracking-tight"
                >
                  {selected.name}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {total(selected)} · {ownership(selected)}
                </p>
              </div>
              <ServerStatus server={selected} />
            </div>
            <ToolsInspector
              key={selected.id}
              tools={tools}
              source={source}
              server={selected}
              initialQuery={filterTools(selected.tools, query).length ? query : ""}
            />
          </section>
        ) : inspectId ? (
          <p role="status" className="p-4">
            {gt`This integration is no longer available. Refresh or choose another integration.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
