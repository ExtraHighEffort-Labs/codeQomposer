import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  FileText,
  Globe,
  Image,
  MessageSquare,
  NotebookPen,
  Settings2,
} from "lucide-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadForPlan, useThreadLoadFailure } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useWorkspaceDestination } from "../sidebar/useWorkspaceNavigation";
import { GuideVignette } from "./GuideArt";
import { ArtifactThumbnail } from "./GuideArtifacts";
import {
  filterArtifactGroups,
  groupArtifacts,
  mimeShortLabel,
  savedName,
  type LibraryKind,
} from "./GuideArtifacts.logic";
import {
  GUIDE_SHELF,
  NO_SHELVES,
  restoredArtifacts,
  sameSource,
  Shelves,
} from "./guideShelf.logic";
import { useGuideArtifacts } from "./useGuideArtifacts";
import "./GuideLibrary.css";

export interface LibrarySource {
  shell: EnvironmentThreadShell;
  project: EnvironmentProject;
  machine: string;
  key: string;
}

// Each conversation needs its own live projection and preview list.
const PAGE_SIZE = 4;
const icons = { website: Globe, image: Image, document: FileText, note: NotebookPen };

function ConversationGallery({
  source,
  kind,
  page,
}: {
  source: LibrarySource;
  kind: LibraryKind | undefined;
  page: number | undefined;
}) {
  const gt = useGT();
  const { shell, project, machine } = source;
  const { environmentId, id } = shell;
  const ref = scopeThreadRef(environmentId, id);
  const thread = useThreadForPlan(ref, (projection) => projection);
  const load = useThreadLoadFailure(environmentId, id);
  const previews = useGuideArtifacts(ref, thread, shell.providerInstanceId);
  const [shelves] = useLocalStorage(GUIDE_SHELF, NO_SHELVES, Shelves);
  const restores = shelves.find((shelf) => sameSource(shelf, ref))?.restores;
  const groups = groupArtifacts(restoredArtifacts(previews.artifacts, restores ?? []));
  const visible = filterArtifactGroups(groups, kind ?? "all");
  const context = { env: environmentId, thread: id, page, kind };
  const chat = buildThreadRouteParams(ref);
  return (
    <section data-library-source="">
      <header>
        <div>
          <h2>{shell.title}</h2>
          <p>
            {project.title} · {machine}
            {shell.branch ? " / " + shell.branch : ""}
          </p>
        </div>
        <Link
          to="/$environmentId/$threadId"
          params={chat}
          aria-label={gt`Open ${{ chat: shell.title }} in ${{ machine }}`}
        >
          <MessageSquare size={15} aria-hidden />
          {gt`Open chat`}
        </Link>
        <details>
          <summary>
            {gt`Context`}
            <ChevronDown size={14} aria-hidden />
          </summary>
          <div>
            <Link to="/tools" search={{ ...context, section: "activity" }}>
              {gt`Activity`}
            </Link>
            <Link to="/tools" search={{ ...context, section: "handoffs" }}>
              {gt`Handoffs`}
            </Link>
            <Link to="/settings/tools" search={{ machine: environmentId, thread: id }}>
              {gt`Tools & MCP`}
            </Link>
          </div>
        </details>
      </header>
      {load.failed || previews.error ? (
        <p role="alert">
          {load.failed
            ? gt`Couldn’t load this conversation.`
            : gt`Couldn’t load saved website versions.`}
          <button
            type="button"
            onClick={() => {
              if (load.failed) load.retry();
              if (previews.error) previews.refresh();
            }}
          >
            {gt`Retry`}
          </button>
        </p>
      ) : !thread || previews.loading ? (
        <p role="status">{gt`Loading artifacts…`}</p>
      ) : !visible.length ? (
        <p role="status">
          {groups.length
            ? gt`No items of this type in this conversation.`
            : gt`No finished work in this conversation yet.`}
        </p>
      ) : null}
      {thread && visible.length ? (
        <div data-library-grid="">
          {visible.map(({ group, latest, versions, kind: category }) => {
            const Icon = icons[category];
            return (
              <article key={group} data-library-kind={category}>
                <div data-library-media="" aria-hidden="true" inert>
                  {latest.mime === "application/pdf" ? (
                    <FileText size={42} />
                  ) : (
                    <ArtifactThumbnail source={ref} artifact={latest} />
                  )}
                </div>
                <h3>
                  <Link
                    to="/tools"
                    search={{ ...context, section: "artifacts", item: latest.id }}
                    title={latest.title}
                  >
                    {latest.title}
                  </Link>
                </h3>
                <footer>
                  <Icon size={14} aria-hidden />
                  <span>
                    {latest.previewId
                      ? gt`Website capture`
                      : (mimeShortLabel(latest.mime) ?? latest.mime)}
                  </span>
                  {versions.length > 1 || latest.version > 1 ? (
                    <span>{savedName(latest, gt)}</span>
                  ) : null}
                  <time dateTime={latest.at}>
                    {new Date(latest.at).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}
                  </time>
                </footer>
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function GuideLibrary({
  sources,
  selected,
}: {
  sources: readonly LibrarySource[];
  selected: LibrarySource | null;
}) {
  const gt = useGT();
  const go = useWorkspaceDestination();
  const navigate = useNavigate();
  const { kind, page, env, thread } = useSearch({ from: "/_chat/tools" });
  const pages = Math.max(1, Math.ceil(sources.length / PAGE_SIZE));
  const current = Math.min(page ?? 1, pages);
  const start = (current - 1) * PAGE_SIZE;
  const visible = selected ? [selected] : sources.slice(start, start + PAGE_SIZE);
  const filters = [
    { id: undefined, label: gt`All` },
    { id: "website", label: gt`Websites` },
    { id: "image", label: gt`Images` },
    { id: "document", label: gt`Documents` },
    { id: "note", label: gt`Notes` },
  ] as const;
  return (
    <div data-library="">
      <div data-library-content="">
        <header>
          <h1>
            <BookOpen size={23} aria-hidden />
            {gt`Library`}
          </h1>
          {sources.length ? (
            <select
              value={selected?.key ?? ""}
              aria-label={gt`Choose a project and conversation`}
              onChange={(event) => {
                const next = sources.find((source) => source.key === event.target.value);
                void navigate({
                  to: "/tools",
                  search: { env: next?.shell.environmentId, thread: next?.shell.id, kind },
                });
              }}
            >
              <option value="">{gt`Recent conversations`}</option>
              {sources.map(({ key, project, shell, machine }) => (
                <option key={key} value={key}>
                  {project.title} · {shell.title} · {machine}
                  {shell.branch ? " / " + shell.branch : ""}
                </option>
              ))}
            </select>
          ) : null}
          <Link to="/settings/tools" search={{ machine: env, thread }}>
            <Settings2 size={15} aria-hidden />
            {gt`Tools & MCP`}
            <ArrowUpRight size={13} aria-hidden />
          </Link>
        </header>
        {sources.length ? (
          <>
            <nav aria-label={gt`Filter artifacts`}>
              {filters.map((filter) => (
                <Link
                  key={filter.id ?? "all"}
                  to="/tools"
                  search={{ env, thread, page, kind: filter.id }}
                  activeOptions={{ exact: true }}
                  data-selected={filter.id === kind}
                >
                  {filter.label}
                </Link>
              ))}
            </nav>
            {visible.map((source) => (
              <ConversationGallery
                key={source.key}
                source={source}
                kind={kind}
                page={selected ? undefined : current}
              />
            ))}
            {!selected && pages > 1 ? (
              <footer>
                <span>
                  {gt`Conversations ${{ first: start + 1 }}–${{ last: start + visible.length }} of ${{ count: sources.length }}`}
                </span>
                {current > 1 ? (
                  <Link to="/tools" search={{ kind, page: current - 1 }}>
                    <ArrowLeft size={14} aria-hidden />
                    {gt`Newer`}
                  </Link>
                ) : null}
                {current < pages ? (
                  <Link to="/tools" search={{ kind, page: current + 1 }}>
                    {gt`Older`}
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                ) : null}
              </footer>
            ) : null}
          </>
        ) : (
          <div data-library-empty="">
            <GuideVignette />
            <h2>{gt`No saved work yet`}</h2>
            <p>
              {gt`Websites, images, documents and notes from your conversations will appear here.`}
            </p>
            <button type="button" onClick={() => go("new")}>
              {gt`New chat`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
