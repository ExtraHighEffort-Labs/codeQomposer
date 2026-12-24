/* oxlint-disable shadcn/no-unknown-classes -- ax and ap are the two panels in ToolGuide.css. */
import { Link, useBlocker, useNavigate, useSearch } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  GitBranch,
  Images,
  Monitor,
  RotateCw,
  Send,
  Wrench,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import {
  useAllEnvironmentShellsBootstrapped,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useThreadForPlan, useThreadLoadFailure } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { ProviderMark } from "../runs/RunArt";
import { useWorkspaceDestination } from "../sidebar/useWorkspaceNavigation";
import { SidebarInset } from "../ui/sidebar";
import "./ToolGuide.css";
import { GuideActivityIndex, GuideActivityPage } from "./GuideActivity";
import { guideActivity } from "./guideActivity.logic";
import { GuideApproval } from "./GuideApproval";
import { GuideArtifactIndex, GuideArtifacts } from "./GuideArtifacts";
import { GuideLibrary, type LibrarySource as Source } from "./GuideLibrary";
import { GuideHandoffIndex, GuideHandoff } from "./GuideHandoff";
import { GuideStamp } from "./GuideArt";
import { ToolGuideContext, type GuideTab, type GuideView } from "./guide";
import { useGuideTools } from "./useGuideTools";
import { useGuideShelf } from "./useGuideShelf";
import compass from "./compass.svg";
import "./GuideLayout.css";

type ContextTab = Exclude<GuideTab, "tools">;
const panes = {
  activity: { icon: Activity, Index: GuideActivityIndex, Page: GuideActivityPage },
  artifacts: { icon: Images, Index: GuideArtifactIndex, Page: GuideArtifacts },
  handoffs: { icon: Send, Index: GuideHandoffIndex, Page: GuideHandoff },
};
function SourcePicker({
  items,
  selected,
  choose,
}: {
  items: readonly Source[];
  selected?: string;
  choose: (next: Source) => void;
}) {
  const gt = useGT();
  return (
    <select
      data-guide-source=""
      aria-label={gt`Choose a project and conversation`}
      value={selected ?? ""}
      onChange={(e) => {
        const item = items.find((x) => x.key === e.target.value);
        if (item) choose(item);
      }}
    >
      {!selected ? <option value="">{gt`Choose a conversation`}</option> : null}
      {items.map(({ key, project, shell, machine }) => (
        <option key={key} value={key}>
          {project.title} · {shell.title} · {machine}
          {shell.branch ? " / " + shell.branch : ""}
        </option>
      ))}
    </select>
  );
}

function GuidePage({
  source,
  sources,
  choose,
  tab,
}: {
  source: Source;
  sources: readonly Source[];
  choose: (next: Source) => void;
  tab: ContextTab;
}) {
  const { shell, project, machine } = source;
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId } = shell;
  const { item, kind, page } = useSearch({ from: "/_chat/tools" });
  const librarySearch = page ? { page, kind } : { env: environmentId, thread: shell.id, kind };
  const ref = scopeThreadRef(environmentId, shell.id);
  const target = { threadId: shell.id, projectId: shell.projectId };
  const thread = useThreadForPlan(ref, (p) => p);
  const { entries } = useProjectModelChoices(environmentId, shell.projectId);
  const entry = entries.find((e) => e.instanceId === shell.providerInstanceId);
  const agent = entry?.displayName ?? shell.providerInstanceId;
  const repo =
    project.repositoryIdentity?.displayName ??
    project.workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1) ??
    project.title;
  const [detail, setDetail] = useState(!!item);
  const load = useThreadLoadFailure(environmentId, shell.id);
  const [activityId, setActivity] = useState<string | null>(null);
  const indexFocus = useRef<HTMLDivElement>(null);
  const detailFocus = useRef<HTMLElement>(null);
  function showDetail() {
    setDetail(true);
    if (window.matchMedia("(max-width: 899px)").matches)
      queueMicrotask(() => detailFocus.current?.focus());
  }
  function showIndex() {
    setDetail(false);
    queueMicrotask(() => indexFocus.current?.focus());
  }
  function openChat(threadId?: ThreadId) {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId ?? shell.id)),
    });
  }
  function openTab(section: GuideTab, selectedItem = item) {
    if (section !== tab || selectedItem !== item)
      void navigate({
        to: "/tools",
        search: { env: environmentId, thread: shell.id, section, item: selectedItem, kind, page },
      });
  }
  const tools = useGuideTools(environmentId, target, shell.latestRun?.status);
  const activities = guideActivity(thread, tools.events);
  const activity =
    activities.find((a) => a.id === activityId) ??
    activities.find((a) => a.kind === "tool") ??
    activities[0] ??
    null;
  const shelf = useGuideShelf({
    ref,
    shell,
    thread,
    agent,
    activities,
    openTab,
    showDetail,
    selectedItem: item,
  });
  function selectActivity(id: string) {
    setActivity(id);
    openTab("activity");
    showDetail();
  }
  const error = shelf.shelfError ?? tools.toolsError;
  const busy = tools.busy || shelf.sending;
  const view: GuideView = {
    ...tools,
    ...shelf,
    ref,
    shell,
    thread,
    project: project.title,
    machine,
    agent,
    repo,
    tab,
    openChat,
    showDetail,
    openTab,
    error,
    activities,
    activity,
    selectActivity,
    busy,
  };
  const tabs = [
    { id: "activity", label: gt`Activity`, count: activities.length },
    {
      id: "artifacts",
      label: gt`Artifacts`,
      count: new Set(shelf.artifacts.map((a) => a.group)).size,
    },
    { id: "handoffs", label: gt`Handoffs`, count: shelf.drafts.length },
  ] as const;
  const { Index, Page } = panes[tab];
  const title = tabs.find((item) => item.id === tab)?.label;
  const selected =
    tab === "activity"
      ? activity?.title
      : tab === "artifacts"
        ? shelf.artifact?.title
        : shelf.draft?.sentThreadId
          ? gt`Sent`
          : shelf.draft
            ? gt`Draft`
            : null;
  const run = shell.latestRun?.status;
  const status =
    run === "running" || run === "starting" || run === "preparing"
      ? gt`Working`
      : run === "waiting"
        ? gt`Waiting`
        : run === "queued"
          ? gt`Queued`
          : run === "completed"
            ? gt`Done`
            : run === "failed"
              ? gt`Failed`
              : run
                ? gt`Stopped`
                : gt`Ready`;
  const time = new Date(shell.updatedAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  useBlocker({
    disabled: !busy && !shelf.hasUnsavedDrafts,
    shouldBlockFn: ({ next }) => {
      if (
        next.routeId === "/_chat/tools" &&
        next.search.env === environmentId &&
        next.search.thread === shell.id &&
        next.search.section &&
        next.search.section !== "tools"
      )
        return false;
      return busy || !window.confirm(gt`Leave this conversation and discard unsaved handoffs?`);
    },
    enableBeforeUnload: false,
  });
  return (
    <ToolGuideContext value={view}>
      <div
        data-tool-guide=""
        data-guide-tab={tab}
        data-detail={detail ? "yes" : "no"}
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.target instanceof HTMLInputElement ||
            event.target instanceof HTMLTextAreaElement ||
            event.target instanceof HTMLSelectElement
          )
            return;
          if (detail && window.matchMedia("(max-width: 899px)").matches) {
            event.preventDefault();
            showIndex();
          }
        }}
      >
        <div className="ax-root" ref={indexFocus} tabIndex={-1}>
          <Link data-library-return="" to="/tools" search={librarySearch}>
            <ArrowLeft size={15} aria-hidden="true" />
            {gt`Library`}
          </Link>
          <header className="ax-mast">
            <GuideStamp project={project.title} at={shell.updatedAt} />
            <div className="ax-mastcopy">
              <div className="ax-kicker">{gt`Project`}</div>
              <h1 className="ax-title">
                <span className="ax-ell">{project.title}</span>
                <ChevronDown size={13} aria-hidden="true" />
              </h1>
              <div className="ax-meta">
                <Monitor size={13} />
                <span className="ax-ell">{machine}</span>
                {shell.branch ? (
                  <>
                    <span className="ax-sep" />
                    <GitBranch size={13} />
                    <span className="ax-ell">{shell.branch}</span>
                  </>
                ) : null}
                <span className="ax-sep" />
                <span className="ax-mono ax-ell">{repo}</span>
              </div>
            </div>
            <img className="ax-compass" src={compass} width="46" height="52" alt="" />
            <SourcePicker items={sources} selected={source.key} choose={choose} />
          </header>
          <nav className="ax-tabs" aria-label={gt`Conversation context`}>
            {tabs.map((item) => {
              const Icon = panes[item.id].icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={item.id === tab ? "page" : undefined}
                  className={item.id === tab ? "ax-tab ax-on" : "ax-tab"}
                  onClick={() => {
                    openTab(item.id);
                    setDetail(false);
                  }}
                >
                  <span className="ax-tabp">
                    <Icon size={14} aria-hidden="true" />
                    {item.label}
                    <em>{item.count}</em>
                  </span>
                </button>
              );
            })}
          </nav>
          <div className="ax-body">
            <Index />
            <button type="button" data-guide-view="" onClick={showDetail}>
              {gt`Open ${{ section: title }}`}
              <ChevronRight size={14} />
            </button>
          </div>
          <button
            type="button"
            className="ax-foot"
            onClick={() => openChat()}
            aria-label={gt`Return to ${{ chat: shell.title }}`}
          >
            <ProviderMark entry={entry} size={14} />
            <b className="ax-ell">{shell.title}</b>
            <span className="ax-muted ax-ell">{agent}</span>
            <span className="ax-grow" />
            <span className="ax-fstat">
              <span className="ax-dot" />
              {status}
            </span>
            <span className="ax-ftime">{time}</span>
            <span className="ax-open">
              <ArrowUpRight size={14} />
            </span>
          </button>
        </div>
        <section ref={detailFocus} tabIndex={-1} className="ap-root" aria-label={title}>
          <header className="ap-run">
            <button
              data-guide-back=""
              type="button"
              onClick={showIndex}
              aria-label={gt`Back to list`}
            >
              <ArrowLeft size={17} />
            </button>
            <span className="ap-crumb">
              <b className="ax-ell">{project.title}</b>
              <ChevronRight size={13} />
              <button type="button" onClick={showIndex}>
                {title}
              </button>
              {selected ? (
                <>
                  <ChevronRight size={13} />
                  <span className="ax-ell">{selected}</span>
                </>
              ) : null}
            </span>
            <span className="ap-grow" />
            <button
              type="button"
              className="ap-runico"
              onClick={() => void tools.refresh()}
              aria-label={gt`Refresh tools on ${{ machine }}`}
            >
              <Monitor size={14} />
              <span className="ax-ell">{machine}</span>
            </button>
            <details data-guide-options="">
              <summary className="ap-runico ap-ghost" aria-label={gt`Conversation options`}>
                <Ellipsis size={17} />
              </summary>
              <div>
                <SourcePicker items={sources} selected={source.key} choose={choose} />
                <Link to="/settings/tools" search={{ machine: environmentId, thread: shell.id }}>
                  <Wrench size={14} />
                  {gt`Tools & MCP`}
                </Link>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.closest("details")?.removeAttribute("open");
                    void tools.refresh();
                  }}
                >
                  <RotateCw size={14} />
                  {gt`Refresh tools`}
                </button>
                <button type="button" onClick={() => openChat()}>
                  <ArrowUpRight size={14} />
                  {gt`Open in chat`}
                </button>
              </div>
            </details>
          </header>
          <GuideApproval
            environmentId={environmentId}
            target={target}
            onDecision={tools.refresh}
            initial={tools.initial}
          />
          {error ? (
            <div data-guide-error="" role="alert">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => {
                  shelf.clearShelfError();
                  tools.clearToolsError();
                }}
                aria-label={gt`Dismiss`}
              >
                <X size={16} />
              </button>
            </div>
          ) : null}
          {tab === "artifacts" &&
          !shelf.artifact &&
          (item || !thread || shelf.previewsLoading || shelf.previewsError) ? (
            <div data-guide-empty="" role="status">
              {load.failed || shelf.previewsError ? (
                <>
                  <p>{gt`Couldn’t load this conversation or its saved previews.`}</p>
                  <button
                    type="button"
                    onClick={() => {
                      load.retry();
                      shelf.refreshPreviews();
                    }}
                  >
                    {gt`Retry`}
                  </button>
                </>
              ) : !thread || shelf.previewsLoading ? (
                gt`Loading artifacts…`
              ) : (
                gt`This artifact is no longer available.`
              )}
              <Link to="/tools" search={librarySearch}>
                {gt`Back to Library`}
              </Link>
            </div>
          ) : (
            <Page />
          )}
        </section>
      </div>
    </ToolGuideContext>
  );
}

function GuideSource({
  sources,
  tab,
  env,
  thread,
}: {
  sources: readonly Source[];
  tab: ContextTab | undefined;
  env: string | undefined;
  thread: string | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const go = useWorkspaceDestination();
  const [first] = useState(() => sources[0]?.key);
  const { item } = useSearch({ from: "/_chat/tools" });
  const current =
    thread && env
      ? sources.find((item) => item.shell.environmentId === env && item.shell.id === thread)
      : !thread && !env && !item
        ? sources.find((item) => item.key === first)
        : null;
  function choose(next: Source) {
    void navigate({
      to: "/tools",
      search: { env: next.shell.environmentId, thread: next.shell.id, section: tab },
    });
  }
  if (!tab && !item && ((!env && !thread) || current))
    return <GuideLibrary sources={sources} selected={env && thread ? (current ?? null) : null} />;
  if (!current)
    return (
      <div data-guide-empty="">
        <img src={compass} alt="" width="62" height="70" />
        <h1>{gt`Library`}</h1>
        <p>
          {sources.length
            ? gt`This conversation is unavailable. Reconnect its machine or choose another conversation.`
            : gt`Start a conversation or reconnect the original machine to see saved work.`}
        </p>
        {sources.length ? (
          <SourcePicker items={sources} choose={choose} />
        ) : (
          <button type="button" onClick={() => go("new")}>
            {gt`New chat`}
          </button>
        )}
        <Link to="/tools" search={{}}>
          {gt`Back to Library`}
        </Link>
      </div>
    );
  return (
    <GuidePage
      key={current.key}
      source={current}
      sources={sources}
      tab={tab ?? "artifacts"}
      choose={choose}
    />
  );
}

export function ToolGuide() {
  const gt = useGT();
  const { env, thread, section } = useSearch({ from: "/_chat/tools" });
  const ready = useAllEnvironmentShellsBootstrapped();
  const hidden = useHiddenThreadKeys();
  const projects = useProjects();
  const machines = new Map(useEnvironments().environments.map((m) => [m.environmentId, m.label]));
  const sources = useQuietThreadShells()
    .flatMap((shell) => {
      if (shell.deletedAt || shell.archivedAt) return [];
      const ref = scopeThreadRef(shell.environmentId, shell.id);
      if (hidden.has(threadKey(ref))) return [];
      const project = projects.find(
        (p) => p.id === shell.projectId && p.environmentId === shell.environmentId,
      );
      return project
        ? [
            {
              shell,
              project,
              machine: machines.get(shell.environmentId) ?? shell.environmentId,
              key: scopedThreadKey(ref),
            },
          ]
        : [];
    })
    .sort((a, b) => b.shell.updatedAt.localeCompare(a.shell.updatedAt));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {ready || sources.length ? (
        <GuideSource
          sources={sources}
          env={env}
          thread={thread}
          tab={section === "tools" ? undefined : section}
        />
      ) : (
        <div role="status" data-guide-empty="">
          {gt`Loading conversations…`}
        </div>
      )}
    </SidebarInset>
  );
}
