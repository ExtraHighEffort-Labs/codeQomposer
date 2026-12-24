import type { ToolGuideServer } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { Check, LockKeyhole, Monitor, PencilLine, PlugZap } from "lucide-react";
import { useState } from "react";
import {
  computePendingChanges,
  countToolAccess,
  filterTools,
  formatClockTime,
  formatDurationMs,
  toolDisplayLabel,
} from "../toolGuide/GuideDirectory.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { GuideDirectoryRule } from "../toolGuide/GuideDirectory";
import type { ToolsInventory } from "./ToolsDirectory";
import type { ToolSource } from "./toolConversations.logic";

export function ToolsInspector({
  tools,
  server,
  source,
  initialQuery,
}: {
  tools: ToolsInventory;
  server: ToolGuideServer;
  source: ToolSource;
  initialQuery: string;
}) {
  const gt = useGT();
  const [query, setQuery] = useState(initialQuery);
  const [showAll, setShowAll] = useState(false);
  const matched = filterTools(server.tools, query);
  const visible = showAll || query.trim() ? matched : matched.slice(0, 5);
  const { testResult, busy, canApply, configure, setConfigure, changes } = tools;
  const pending = computePendingChanges(server, changes);
  const access = countToolAccess(server.tools);
  const editable = server.managed && canApply;
  const scope = gt`${{ project: source.project }} on ${{ machine: source.machine }}`;
  const labels = { allow: gt`Allow`, ask: gt`Ask first`, off: gt`Off` };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
        <Monitor size={15} aria-hidden />
        <span className="min-w-0 flex-[1_1_9rem] wrap-anywhere">
          {[scope, server.account].filter(Boolean).join(" · ")}
        </span>
        {tools.canTest ? (
          <Button variant="outline" size="sm" onClick={tools.test} disabled={busy}>
            <PlugZap aria-hidden />
            {gt`Test connection`}
          </Button>
        ) : null}
      </div>
      {testResult ? (
        <p role="status" className="wrap-anywhere text-sm">
          <strong
            className={testResult.ok ? "text-success-foreground" : "text-destructive-foreground"}
          >
            {testResult.ok ? gt`Test passed` : gt`Test failed`}
          </strong>
          {" · "}
          {formatClockTime(testResult.at)}
          {" · "}
          {formatDurationMs(testResult.durationMs)}
          {" · "}
          {testResult.detail}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{gt`Permissions`}</h3>
          {server.tools.length ? (
            <p className="text-xs text-muted-foreground">
              {gt`${{ read: access.read }} read · ${{ write: access.write }} write · ${{ unknown: access.unknown }} unknown`}
            </p>
          ) : null}
        </div>
        {editable && server.tools.length ? (
          configure ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfigure(false)}>
                {gt`Cancel`}
              </Button>
              <Button
                size="sm"
                disabled={busy || !pending.length || pending.length !== changes.size}
                onClick={tools.apply}
              >
                <Check aria-hidden />
                {pending.length
                  ? gt`${plural(
                      { count: pending.length },
                      {
                        one: part`Apply ${n} change`,
                        other: part`Apply ${n} changes`,
                      },
                    )}`
                  : gt`Apply changes`}
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfigure(true)} disabled={busy}>
              <PencilLine aria-hidden />
              {gt`Edit permissions`}
            </Button>
          )
        ) : null}
      </div>
      <p className="flex items-start gap-2 wrap-anywhere text-sm text-muted-foreground">
        {!editable ? <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
        {!server.managed
          ? gt`The provider controls access to these tools. Permissions are read-only here.`
          : !canApply
            ? gt`You can view permissions for ${{ scope }} but cannot change them.`
            : gt`Changes apply only to ${{ scope }}.`}
      </p>
      {configure && changes.size ? (
        <div className="grid gap-1 rounded-lg bg-you-soft p-3 text-sm text-you-text" role="status">
          {pending.length !== changes.size
            ? gt`The available tools changed. Cancel your edits and review the current permissions.`
            : pending.map((change) => (
                <span key={change.tool} className="wrap-anywhere">
                  {change.title} · {labels[change.from]} → {labels[change.to]}
                </span>
              ))}
        </div>
      ) : null}
      {server.tools.length ? (
        <>
          <Input
            type="search"
            placeholder={gt`Search tools…`}
            aria-label={gt`Search tools in ${{ server: server.name }}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {visible.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {visible.map((tool) => {
                const label = toolDisplayLabel(tool);
                const rule = changes.get(tool.name) ?? tool.rule;
                return (
                  <li key={tool.name} className="flex flex-wrap items-center gap-2 py-3">
                    <div className="grid min-w-0 flex-[1_1_13rem] gap-1 wrap-anywhere">
                      <span className="font-medium">{label}</span>
                      <span className="text-xs text-muted-foreground">
                        {label !== tool.name ? (
                          <>
                            <code>{tool.name}</code>
                            {" · "}
                          </>
                        ) : null}
                        {tool.access === "read"
                          ? gt`Read`
                          : tool.access === "write"
                            ? gt`Write`
                            : gt`Unknown access`}
                      </span>
                      {tool.description ? (
                        <details className="text-sm text-muted-foreground">
                          <summary className="cursor-pointer py-1 text-xs">
                            {gt`Description`}
                          </summary>
                          <p className="whitespace-pre-wrap">{tool.description}</p>
                        </details>
                      ) : null}
                    </div>
                    {editable && configure ? (
                      <GuideDirectoryRule
                        item={tool}
                        currentRule={rule}
                        disabled={busy}
                        setRule={tools.setRule}
                      />
                    ) : (
                      <span className="text-sm font-medium text-muted-foreground">
                        {server.managed ? labels[tool.rule] : gt`Provider managed`}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p role="status">{gt`No matching tools.`}</p>
          )}
          {!query.trim() && matched.length > 5 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowAll(!showAll)}
              aria-expanded={showAll}
            >
              {showAll ? gt`Show fewer tools` : gt`View all ${{ count: matched.length }} tools`}
            </Button>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground">
          {server.status === "auth"
            ? gt`Sign in with the provider to see the available tools.`
            : server.status === "unavailable"
              ? gt`The server is unavailable. Check its connection and refresh.`
              : gt`This server did not report any tools.`}
        </p>
      )}
    </>
  );
}
