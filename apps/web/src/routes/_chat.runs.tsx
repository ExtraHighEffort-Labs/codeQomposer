import { createFileRoute, Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { NeedsYouPane } from "../components/sidebar/InboxDialog";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { usePendingDecisionCount } from "../components/sidebar/SidebarAttentionBlock";
import { SidebarInset } from "../components/ui/sidebar";
import { Button } from "../components/ui/button";
import { useQuietThreadShells } from "../state/entities";
import "../styles/conversations-page.css";

const RunsPage = lazy(() =>
  import("../components/runs/RunsPage").then((m) => ({ default: m.RunsPage })),
);
const History = lazy(() =>
  import("../components/sidebar/ConversationHistory").then((m) => ({
    default: m.ConversationHistory,
  })),
);

type ConversationsSearch = {
  view?: "history" | "live" | "needs-you";
  filter?: "all" | "settled" | "snoozed" | "archived";
  project?: string;
};

function conversationSearch(search: Record<string, unknown>): ConversationsSearch {
  const { view, filter, project } = search;
  return {
    ...(view === "history" || view === "live" || view === "needs-you" ? { view } : {}),
    ...(filter === "settled" || filter === "snoozed" || filter === "archived" ? { filter } : {}),
    ...(typeof project === "string" && project ? { project } : {}),
  };
}

export const Route = createFileRoute("/_chat/runs")({
  validateSearch: conversationSearch,
  component: ConversationsPage,
});

function ConversationsPage() {
  const gt = useGT();
  const { view = "live", filter = "all", project } = Route.useSearch();
  const navigate = Route.useNavigate();
  const back = useNavigateToMainApp();
  const waiting = usePendingDecisionCount(useQuietThreadShells());
  const tabs = [
    ["history", gt`History`],
    ["live", gt`Live`],
    ["needs-you", gt`Needs you`],
  ] as const;
  return (
    <SidebarInset data-conversations="" aria-label={gt`Conversations`}>
      <header data-conversations-header="">
        <Button variant="ghost" size="sm" onClick={() => void back()}>
          <ArrowLeftIcon aria-hidden />
          {gt`Back`}
        </Button>
        <h1>{gt`Conversations`}</h1>
        <nav aria-label={gt`Conversation views`}>
          {tabs.map(([id, label]) => (
            <Link
              key={id}
              to="/runs"
              search={{
                view: id,
                ...(filter === "all" ? {} : { filter }),
                ...(project ? { project } : {}),
              }}
              activeOptions={{ exact: true }}
              activeProps={{}}
              data-selected={view === id || undefined}
              aria-current={view === id ? "page" : undefined}
              replace
            >
              {label}
              {id === "needs-you" && waiting > 0 && <span aria-hidden>{waiting}</span>}
            </Link>
          ))}
        </nav>
      </header>
      <div data-conversations-view={view}>
        <Suspense
          fallback={
            <div role="status" className="p-4 text-muted-foreground">
              {gt`Loading conversations…`}
            </div>
          }
        >
          {view === "live" ? (
            <RunsPage />
          ) : view === "needs-you" ? (
            <NeedsYouPane onClose={() => void back()} />
          ) : (
            <History
              filter={filter}
              project={project ?? null}
              onFilter={(next, key) =>
                void navigate({
                  search: {
                    view: "history",
                    ...(next === "all" ? {} : { filter: next }),
                    ...(key ? { project: key } : {}),
                  },
                  replace: true,
                })
              }
            />
          )}
        </Suspense>
      </div>
    </SidebarInset>
  );
}
