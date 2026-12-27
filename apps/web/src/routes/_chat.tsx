import { Outlet, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { chatRouteLocation } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useLastWorkspaceTracking } from "../lastWorkspace";

function ChatRouteLayout() {
  useLastWorkspaceTracking();
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warm only the main screen modules after mount, without running route guards or loaders
  useEffect(() => {
    const warm = () => {
      for (const id of [
        "/_chat/",
        "/_chat/draft/$draftId",
        "/_chat/runs",
        "/_chat/settings",
        "/_chat/settings/general",
      ] as const) {
        const route = router.routesById[id];
        if (route) void router.loadRouteChunk(route)?.catch(() => undefined);
      }
    };
    if (typeof window.requestIdleCallback === "function") {
      const idle = window.requestIdleCallback(warm, { timeout: 2500 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(warm, 200);
    return () => window.clearTimeout(timer);
  }, [router]);
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return chatRouteLocation(location);
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadViews(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadViews(context.appModalPage, params),
  onLeave: () => retainThreadViews(false, {}),
});

function retainThreadViews(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  const threadRef = target?.kind === "server" ? target.threadRef : null;
  retainThreadFindForRoute({ modalPage, threadRef });
}
