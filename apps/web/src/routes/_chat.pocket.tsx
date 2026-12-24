import { useLayoutEffect } from "react";
import { useRightPanelStore } from "../rightPanelStore";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { useQuietThreadShell, useAllEnvironmentShellsBootstrapped } from "../state/entities";
import type { PocketTool, PocketView } from "../components/pocket/PocketTypes";

interface PocketSearch {
  machine?: string | undefined;
  thread?: string | undefined;
  view?: PocketView | undefined;
  tool?: PocketTool | undefined;
}

function identifier(value: unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : undefined;
}

export const Route = createFileRoute("/_chat/pocket")({
  validateSearch: ({ machine, thread, view, tool }: Record<string, unknown>): PocketSearch => ({
    machine: identifier(machine),
    thread: identifier(thread),
    view:
      view === "chats" || view === "inbox" || view === "chat" || view === "workspace"
        ? view
        : undefined,
    tool:
      tool === "files" || tool === "changes" || tool === "terminal" || tool === "preview"
        ? tool
        : undefined,
  }),
  component: SharedDestination,
});

function SharedDestination() {
  const { machine, thread, view, tool } = Route.useSearch();
  const target = resolveThreadRouteTarget({
    ...(machine ? { environmentId: machine } : {}),
    ...(thread ? { threadId: thread } : {}),
  });
  const ref = target?.kind === "server" ? target.threadRef : null;
  const shell = useQuietThreadShell(ref);
  const ready = useAllEnvironmentShellsBootstrapped();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reopen only the requested diff on its own existing conversation before redirecting.
  useLayoutEffect(() => {
    if (view === "workspace" && tool === "changes" && ref && shell)
      useRightPanelStore.getState().open(ref, "diff");
  }, [ref, shell, tool, view]);
  if (view === "inbox") return <Navigate replace to="/runs" search={{ view: "needs-you" }} />;
  if (ref && (view === "chat" || view === "workspace" || !view)) {
    if (view === "workspace") {
      if (!ready && !shell) return null;
      if (shell && tool !== "changes")
        return (
          <Navigate
            replace
            to="/machines"
            search={{
              view: "workspace",
              machine: ref.environmentId,
              thread: ref.threadId,
              workspaceProject: shell.projectId,
              tool: tool ?? "preview",
            }}
          />
        );
    }
    return <Navigate replace to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />;
  }
  return <Navigate replace to="/runs" search={{ view: "history" }} />;
}
