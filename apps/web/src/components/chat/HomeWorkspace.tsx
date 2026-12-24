import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  ActivityIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  MessageCircleIcon,
  SquarePenIcon,
} from "lucide-react";
import { memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { tickTextContent } from "../../lib/tickTextContent";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { attentionRequests } from "../../state/attention";
import {
  useDelegatedUnderParent,
  useProject,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentIdentities, useEnvironmentProviders } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { Panorama, ProjectPicture } from "../Panorama";
import { openWorkTarget } from "../project/openWorkTarget";
import { RelativeTime } from "../RelativeTime";
import { useInboxReminders } from "../sidebar/InboxReminders";
import { PostcardRequest } from "../sidebar/PostcardRequest";
import { runElapsed, workingStatus } from "../sidebar/PostcardWorking.logic";
import { ListProblems, pendingDecisions, useListStatus } from "../sidebar/SidebarAttentionBlock";
import { toastManager } from "../ui/toast";
import { selectHomeWorkspace } from "./HomeWorkspace.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

function HomeHeader({ waiting, working }: { waiting: number; working: number }) {
  const gt = useGT();
  const now = new Date(useNowMinute() + ":00Z");
  const hour = now.getHours();
  const environments = useEnvironmentIdentities();
  const { checking, problems } = useListStatus(environments.map((env) => env.environmentId));
  return (
    <div data-draft-hero="">
      <Panorama>
        <p data-panorama-kicker="">
          {now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
        </p>
        <h1>
          {hour < 12 ? gt`Good morning.` : hour < 18 ? gt`Good afternoon.` : gt`Good evening.`}
        </h1>
        <div data-panorama-meta="">
          <Link to="/runs" search={{ view: "needs-you" }}>
            <MessageCircleIcon aria-hidden />
            {waiting
              ? gt`${plural(
                  { count: waiting },
                  {
                    one: part`${{ count: waiting }} needs you`,
                    other: part`${{ count: waiting }} need you`,
                  },
                )}`
              : checking || problems.length
                ? gt`Needs you`
                : gt`All caught up`}
          </Link>
          <Link to="/runs">
            <ActivityIcon aria-hidden />
            {gt`${{ count: working }} working`}
          </Link>
        </div>
        {problems.length > 0 && (
          <p role="status">
            <ListProblems problems={problems} />
          </p>
        )}
      </Panorama>
    </div>
  );
}

function HomeLocation({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const project = useProject(thread);
  const scratch = useServerConfigs().get(thread.environmentId)?.scratchWorkspaceRoot;
  const host = useEnvironmentIdentities().find((env) => env.environmentId === thread.environmentId);
  return (
    <>
      {project && isScratchProject(project, scratch)
        ? gt`No project`
        : (project?.title ?? gt`Project unavailable`)}
      {" · "}
      {host?.label ?? gt`Not connected`}
    </>
  );
}

interface RowProps {
  thread: EnvironmentThreadShell;
  onOpen: () => void;
}

function ResumeRow({ thread, onOpen }: RowProps) {
  const gt = useGT();
  const project = useProject(thread);
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const preview = thread.source.latestVisibleMessage?.text.trim();
  return (
    <button type="button" data-home-row="resume" onClick={onOpen}>
      {project && (
        <ProjectPicture
          projectKey={deriveLogicalProjectKeyFromSettings(project, grouping)}
          artwork={project.illustration?.artwork}
        />
      )}
      <span data-home-facts="">
        <strong dir="auto">{thread.title}</strong>
        <small>
          <HomeLocation thread={thread} /> · <RelativeTime timestamp={thread.updatedAt} />
        </small>
        {preview && <span dir="auto">{preview}</span>}
      </span>
      <span data-home-primary="">
        {gt`Resume`} <ArrowRightIcon aria-hidden />
      </span>
    </button>
  );
}

function WorkingRow({ thread, onOpen }: RowProps) {
  const m = useMessages();
  const providers = useEnvironmentProviders().get(thread.environmentId) ?? [];
  const instance = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const provider = deriveProviderInstanceEntries(providers).find(
    (entry) => entry.instanceId === instance,
  );
  const started = resolveThreadWorkingStartedAt(thread);
  return (
    <button type="button" data-home-row="working" onClick={onOpen}>
      <span data-home-provider="" aria-hidden>
        {provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driverKind}
            displayName={provider.displayName}
            accentColor={provider.accentColor}
            acpRegistryAgentId={provider.acpRegistryAgentId}
            acpRegistryIconUrl={provider.acpRegistryIconUrl}
            iconClassName="size-5"
          />
        ) : (
          <ActivityIcon />
        )}
      </span>
      <span data-home-facts="">
        <strong dir="auto">{thread.title}</strong>
        <small>
          <HomeLocation thread={thread} /> · {provider?.displayName ?? instance}
        </small>
      </span>
      <span data-home-elapsed="">
        <ActivityIcon aria-hidden />
        {started ? (
          <time
            dateTime={started}
            ref={tickTextContent(
              (now) =>
                runElapsed(toServerClock(thread.environmentId, now) - Date.parse(started), m),
              true,
            )}
          />
        ) : (
          workingStatus(thread, m)
        )}
      </span>
      <ChevronRightIcon aria-hidden />
    </button>
  );
}

export const HomeWorkspace = memo(function HomeWorkspace({ onNewChat }: { onNewChat: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const { recent, requests, working } = selectHomeWorkspace(
    threads,
    visits,
    useProjects(),
    useDelegatedUnderParent(),
  );
  const reminders = useInboxReminders();
  const decisions = pendingDecisions(attentionRequests(requests), reminders.until);
  const open = (thread: EnvironmentThreadShell) => {
    void openWorkTarget(thread, (ref) => {
      useThreadSelectionStore.getState().clearSelection();
      return navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    }).catch(() => toastManager.add({ type: "error", title: gt`Could not open a thread` }));
  };
  return (
    <div data-home-dashboard="">
      <HomeHeader waiting={decisions.count} working={working.length} />
      <div data-home-body="">
        <section>
          <div data-home-heading="">
            <h2>{recent ? gt`Pick up where you left off` : gt`Start a conversation`}</h2>
            <Link className="cq-draft-link" to="/runs" search={{ view: "history" }}>
              {gt`History`} <ArrowUpRightIcon aria-hidden />
            </Link>
            {recent && (
              <button type="button" className="cq-draft-link" onClick={onNewChat}>
                <SquarePenIcon aria-hidden /> {gt`New chat`}
              </button>
            )}
          </div>
          {recent ? (
            <ResumeRow thread={recent} onOpen={() => open(recent)} />
          ) : (
            <button type="button" data-home-primary="" onClick={onNewChat}>
              <SquarePenIcon aria-hidden /> {gt`New chat`}
            </button>
          )}
        </section>
        <section data-home-live="">
          <div data-home-heading="">
            <h2>{gt`Needs you`}</h2>
            <Link className="cq-draft-link" to="/runs" search={{ view: "needs-you" }}>
              {gt`All decisions`} <ArrowUpRightIcon aria-hidden />
            </Link>
          </div>
          {decisions.count === 0 ? (
            <p data-home-empty="">{gt`No questions or approvals are waiting.`}</p>
          ) : (
            decisions.items.slice(0, 2).map((item) => (
              <div data-home-decision="" key={item.key}>
                <small>
                  <HomeLocation thread={item.thread} />
                </small>
                <PostcardRequest
                  item={item}
                  active={false}
                  onOpen={() => open(item.conversation ?? item.thread)}
                />
              </div>
            ))
          )}
        </section>
        <section>
          <div data-home-heading="">
            <h2>{gt`Working`}</h2>
            <Link className="cq-draft-link" to="/runs">
              {gt`Live`} <ArrowUpRightIcon aria-hidden />
            </Link>
          </div>
          {working.length === 0 ? (
            <p data-home-empty="">{gt`Nothing running`}</p>
          ) : (
            working
              .slice(0, 4)
              .map((thread) => (
                <WorkingRow
                  key={scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}
                  thread={thread}
                  onOpen={() => open(thread)}
                />
              ))
          )}
        </section>
      </div>
    </div>
  );
});
