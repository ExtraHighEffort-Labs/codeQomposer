import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  PANEL_TOOLS,
  type PanelTool,
  panelToolOf,
} from "@t3tools/client-runtime/state/panel-navigation";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import { hasKnowledgeMapping, type ProjectId, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, LayersIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadShell,
  useServerConfigs,
  useThreadWorkspace,
} from "~/state/entities";
import { useFeatures } from "~/state/features";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "~/state/vcs";
import { PanelCloseButton, PanelTabButton, PanelTabFrame, PanelTabList } from "../PanelBar";
import { PANEL_TOOL_LABELS } from "../panelToolLabels";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { StudioPaneSurface } from "./studioPaneSurfaces";

interface StudioPanelBarProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: StudioPaneSurface;
  /** The role or chat whose panel it is. */
  readonly name: string;
  readonly designAvailable: boolean;
  readonly canPreview: boolean;
  /** Opens other work, where the page's own controls for that are out of sight. */
  readonly browse: ReactNode;
  readonly onOpenChat: () => void;
  readonly onClose: () => void;
}

/** How each tool opens for this chat. One that is missing has nothing to show. */
function useToolActions({
  threadRef,
  projectId,
  designAvailable,
  canPreview,
}: StudioPanelBarProps): Partial<Record<PanelTool, () => void>> {
  const { environmentId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const features = useFeatures(environmentId);
  const config = useServerConfigs().get(environmentId);
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  const cwd = workspace?.worktreePath ?? project?.workspaceRoot ?? null;
  const git = useAtomValue(
    cwd === null
      ? NO_CHAT_GIT_STATUS_ATOM
      : chatGitStatusAtom(vcsEnvironment.status({ environmentId, input: { cwd } })),
  );
  const link = resolveThreadCurrentPullRequestLink(shell?.pullRequests ?? []);
  const open = (kind: "design" | "preview" | "diff" | "files" | "knowledge") => () =>
    useRightPanelStore.getState().open(threadRef, kind);
  return {
    ...(designAvailable && { design: open("design") }),
    ...(canPreview &&
      (serverBrowser || isPreviewSupportedInRuntime()) && {
        preview: open("preview"),
      }),
    ...(link && {
      "pull-request": () =>
        useRightPanelStore.getState().openPullRequest(threadRef, { ...link, projectId }),
    }),
    ...(cwd !== null && git?.isRepo !== false && { diff: open("diff") }),
    ...(cwd !== null && { files: open("files") }),
    ...(features.knowledge &&
      config &&
      hasKnowledgeMapping(config.settings, projectId) && {
        knowledge: open("knowledge"),
      }),
  };
}

/** The pane's one bar: a tab per tool, the chat it belongs to, and the way back to the Team chat. */
export function StudioPanelBar(props: StudioPanelBarProps) {
  const gt = useGT();
  const messages = useMessages();
  const { threadRef, surface, name, browse, onOpenChat, onClose } = props;
  const actions = useToolActions(props);
  const { surfaces } = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const opened = useRightPanelStore(
    (state) => state.userActionRevisionByThreadKey[scopedThreadKey(threadRef)] ?? 0,
  );
  const current = panelToolOf(surface.kind);
  // A tool returns to the page last seen there, such as one of several files.
  const [recent, setRecent] = useState<Partial<Record<PanelTool, string>>>({});
  if (current && recent[current] !== surface.id) setRecent({ ...recent, [current]: surface.id });
  // Opening anything from the list answers it, so the list goes away.
  const [browsing, setBrowsing] = useState<number | null>(null);
  const tools = PANEL_TOOLS.filter((tool) => tool === current || actions[tool]);

  function show(tool: PanelTool) {
    const pages = surfaces.filter(({ kind }) => panelToolOf(kind) === tool);
    const page = pages.find(({ id }) => id === recent[tool]) ?? pages.at(-1);
    if (page) useRightPanelStore.getState().activateSurface(threadRef, page.id);
    else actions[tool]?.();
  }

  return (
    <div
      data-panel-bar=""
      className="flex shrink-0 items-center gap-1 border-b border-border bg-card px-2"
    >
      <ScrollArea
        radius="none"
        hideScrollbars
        scrollFade
        viewportTabIndex={-1}
        className="min-w-0 flex-1"
      >
        <PanelTabList>
          {tools.map((tool) => (
            <PanelTabFrame key={tool} active={tool === current}>
              <PanelTabButton
                selected={tool === current}
                focusStop={tool === current}
                className="h-full px-2"
                onClick={() => show(tool)}
              >
                {messages(PANEL_TOOL_LABELS[tool])}
              </PanelTabButton>
            </PanelTabFrame>
          ))}
        </PanelTabList>
      </ScrollArea>
      {browse && (
        <Popover
          open={browsing === opened}
          onOpenChange={(open) => setBrowsing(open ? opened : null)}
        >
          <PopoverTrigger
            render={
              <Button size="icon-sm" variant="ghost-muted" aria-label={gt`Browse project work`} />
            }
          >
            <LayersIcon aria-hidden />
          </PopoverTrigger>
          <PopoverPopup align="end" padding="compact">
            {browse}
          </PopoverPopup>
        </Popover>
      )}
      <SharedTooltipTrigger
        side="bottom"
        label={gt`Open chat`}
        render={<Button size="xs" variant="ghost-muted" onClick={onOpenChat} />}
      >
        <span className="sr-only">{gt`Open chat`}</span>{" "}
        {name && (
          <span dir="auto" className="max-w-32 truncate max-sm:sr-only">
            {name}
          </span>
        )}
        <ArrowUpRightIcon aria-hidden />
      </SharedTooltipTrigger>
      <PanelCloseButton label={gt`Close`} onClick={onClose} />
    </div>
  );
}
