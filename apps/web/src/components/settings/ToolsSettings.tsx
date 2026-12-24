import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDown, MessagesSquare, RotateCw } from "lucide-react";
import { useState } from "react";
import {
  useAllEnvironmentShellsBootstrapped,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { toolGuideEnvironment } from "../../state/toolGuide";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import { useGuideTools } from "../toolGuide/useGuideTools";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { SettingsPageContainer, useSettingsSearchTarget } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  selectedToolSource,
  toolSources,
  type ToolSource,
  type ToolsSearch,
} from "./toolConversations.logic";
import { ToolDefaultsSettings } from "./ToolDefaultsSettings";
import { ToolsDirectory } from "./ToolsDirectory";
import { McpServersSettings } from "./ToolsSettingsPanel";

function sourceLabel({ project, machine, shell }: ToolSource) {
  return [project, shell.title, machine, shell.branch].filter(Boolean).join(" · ");
}

function Inventory({ source }: { source: ToolSource }) {
  const gt = useGT();
  const { shell } = source;
  const tools = useGuideTools(
    shell.environmentId,
    { projectId: shell.projectId, threadId: shell.id },
    shell.latestRun?.status,
  );
  useBlocker({
    disabled: !tools.busy && !tools.changes.size,
    shouldBlockFn: () => tools.busy || !window.confirm(gt`Discard your unsaved tool permissions?`),
    enableBeforeUnload: false,
  });
  return (
    <div className="grid min-w-0 gap-4">
      {tools.toolsError ? (
        <p role="alert" className="text-destructive-foreground">
          {tools.toolsError}
        </p>
      ) : null}
      {tools.servers.length ? (
        <ToolsDirectory tools={tools} source={source} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status">
            {tools.loading
              ? gt`Loading tools…`
              : tools.toolsError
                ? null
                : gt`No integrations reported for this conversation.`}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={tools.loading || tools.busy}
            onClick={tools.refresh}
          >
            <RotateCw aria-hidden />
            {gt`Refresh`}
          </Button>
        </div>
      )}
    </div>
  );
}

function ScopedInventory({ source }: { source: ToolSource }) {
  const gt = useGT();
  const canRead = useAtomValue(
    toolGuideEnvironment.list.permissionAtom(source.shell.environmentId),
  );
  return canRead ? (
    <Inventory source={source} />
  ) : (
    <p role="status">{gt`You don’t have access to tools in this environment.`}</p>
  );
}

function ConversationTools({ sources, search }: { sources: ToolSource[]; search: ToolsSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const targetRef = useSettingsSearchTarget<HTMLButtonElement>("tools-mcp");
  const [initialKey] = useState(() => {
    const origin = getAppModalReturnThreadTarget();
    const originKey = origin?.kind === "server" ? scopedThreadKey(origin.threadRef) : undefined;
    return (
      selectedToolSource(sources, search, originKey)?.key ??
      selectedToolSource(sources, search)?.key
    );
  });
  const current = selectedToolSource(sources, search, initialKey);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-medium">{gt`Conversation`}</span>
        <Combobox
          items={sources}
          value={current ?? null}
          autoHighlight
          itemToStringLabel={sourceLabel}
          isItemEqualToValue={(a, b) => a.key === b.key}
          onValueChange={(next) => {
            if (!next || next.key === current?.key) return;
            void navigate({
              to: "/settings/tools",
              replace: true,
              search: (previous) => ({
                ...previous,
                env: next.shell.environmentId,
                thread: next.shell.id,
              }),
            });
          }}
        >
          <ComboboxTrigger
            id="tools-mcp"
            ref={targetRef}
            className="min-w-0 max-w-full"
            render={<Button variant="outline" />}
            aria-label={
              current
                ? gt`Conversation: ${{ name: sourceLabel(current) }}`
                : gt`Choose a conversation`
            }
          >
            <MessagesSquare aria-hidden />
            <span className="truncate">
              {current ? sourceLabel(current) : gt`Choose a conversation`}
            </span>
            <ChevronDown aria-hidden />
          </ComboboxTrigger>
          <ComboboxPopup className="w-96">
            <ComboboxSearchInput
              aria-label={gt`Find a conversation`}
              placeholder={gt`Find a conversation…`}
            />
            <ComboboxEmpty>{gt`No matching conversations.`}</ComboboxEmpty>
            <ComboboxList>
              {(item: ToolSource) => (
                <ComboboxItem key={item.key} value={item}>
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate">{item.shell.title}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {[item.project, item.machine, item.shell.branch].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      </div>
      {current ? (
        <ScopedInventory key={current.key} source={current} />
      ) : (
        <p role="status">
          {gt`This conversation is unavailable in the selected scope. Choose another conversation or reconnect the original machine.`}
        </p>
      )}
    </>
  );
}

function ToolsContent({ search }: { search: ToolsSearch }) {
  const gt = useGT();
  const { targets } = useSettingsScope();
  const ready = useAllEnvironmentShellsBootstrapped();
  const hidden = useHiddenThreadKeys();
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const sources = toolSources(shells, projects, targets, hidden);
  const targetRef = useSettingsSearchTarget<HTMLParagraphElement>("tools-mcp");
  if (sources.length) return <ConversationTools sources={sources} search={search} />;
  return (
    <p
      id="tools-mcp"
      tabIndex={-1}
      ref={targetRef}
      role="status"
      className="text-sm text-muted-foreground"
    >
      {!ready
        ? gt`Loading conversations…`
        : !targets.length
          ? gt`Reconnect the selected machine to see its tools.`
          : gt`No conversations in this scope. Start a conversation or select another project to see its tools.`}
    </p>
  );
}

export function ToolsSettings(search: ToolsSearch) {
  const gt = useGT();
  return (
    <SettingsPageContainer title={gt`Tools & MCP`} width="wide">
      <ToolsContent search={search} />
      <McpServersSettings />
      <ToolDefaultsSettings />
    </SettingsPageContainer>
  );
}
