import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CompletedPage } from "@t3tools/client-runtime/state/completion-review";
import { versionPage } from "@t3tools/client-runtime/state/preview-version-selectors";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  isCurrentWork,
  type PostWork,
  postVersion,
  type StudioPullRequest,
} from "@t3tools/client-runtime/state/studio-timeline";
import type {
  ContextMenuItem,
  PreviewVersion,
  ProjectRole,
  ScopedThreadRef,
  StudioPost,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  Columns2Icon,
  PaletteIcon,
  PencilLineIcon,
  SendIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, use, useState } from "react";
import { create } from "zustand";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { observeIntersection } from "~/lib/observeIntersection";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { readLocalApi } from "~/localApi";
import { setActivePreviewTab, useThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useFeatures } from "~/state/features";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { useLinkedThreadPullRequestSummary } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { openDesignVersion } from "../preview/openDesign";
import type { ComparedPage } from "../preview/PreviewVersionsContext";
import { indexPreviewVersions } from "../preview/previewVersionIndex";
import { livePage } from "../preview/saveLivePage.logic";
import { usePreviewSession } from "../preview/usePreviewSession";
import { useSaveLivePage } from "../preview/useSaveLivePage";
import { usePreviewVersionImage, usePreviewVersions } from "../preview/usePreviewVersions";
import { showPullRequestLinkContextMenu } from "../pullRequest/pullRequestLinkContextMenu";
import {
  pullRequestChecksStatePresentation,
  resolvePullRequestState,
} from "../pullRequest/pullRequestPresentation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { StudioDesignsContext } from "./studioLinks";
import type { StudioSource } from "./StudioReferences";
import "./StudioCards.css";

type Design = NonNullable<StudioPost["designs"]>[number];

/** A comparison a card asked for. The panel takes it once it has the chat's versions. */
export const useStudioCompare = create<{
  readonly request: {
    readonly threadKey: string;
    readonly snapshotId: string;
    readonly page: ComparedPage | null;
  } | null;
}>(() => ({ request: null }));

/** Right-click, or the menu key, anywhere on a card. Text and links in it keep their own menu. */
function cardMenu(
  items: readonly (ContextMenuItem & { readonly run: () => void })[],
  label: string,
) {
  return {
    "aria-label": label,
    onKeyDown: openContextMenuFromKeyboard,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const api = readLocalApi();
      if (!api || items.length === 0) return;
      event.preventDefault();
      const position = { x: event.clientX, y: event.clientY };
      void api.contextMenu
        .show(
          items.map(({ run: _run, ...item }) => item),
          position,
          contextMenuSourceOf(event),
        )
        .then((picked) => items.find(({ id }) => id === picked)?.run())
        .catch(() => undefined);
    },
  };
}

/** The picture is a second way to press the card's Open button, so only a pointer reaches it. */
function CardShot({
  threadRef,
  versionId,
  icon,
  onOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly versionId: string | null;
  readonly icon: ReactNode;
  readonly onOpen: (() => void) | undefined;
}) {
  const [near, setNear] = useState(false);
  const { src } = usePreviewVersionImage(threadRef, near ? versionId : null);
  return (
    <button
      type="button"
      data-studio-card-shot=""
      tabIndex={-1}
      aria-hidden
      disabled={!onOpen}
      onClick={onOpen}
      // A long chat would otherwise hold every picture in it.
      ref={(node) =>
        node
          ? observeIntersection(node, (entry) => setNear(entry.isIntersecting), {
              root: node.closest("[data-studio-timeline] [role=group]"),
              rootMargin: "240px 0px",
            })
          : undefined
      }
    >
      {src === null ? icon : <img src={src} alt="" decoding="async" draggable={false} />}
    </button>
  );
}

/** A saved design's picture, name and own actions. `children` are the ones that build it. */
export function StudioDesignCard({
  source,
  design: { id, number, title },
  reviser,
  disabled,
  children,
}: {
  readonly source: StudioSource;
  readonly design: Design;
  /** The Design role that made it. Absent on another role's copy, which has its own number. */
  readonly reviser: ProjectRole | undefined;
  readonly disabled: boolean;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { environmentId, threadId, onOpenThread, compose } = source;
  const features = useFeatures(environmentId);
  const threadRef = scopeThreadRef(environmentId, threadId);
  // Read again for each new design. The ordinary list leaves designs out.
  const newest = Math.max(
    number,
    ...[...use(StudioDesignsContext).values()]
      .filter((entry) => entry.threadId === threadId)
      .map((entry) => entry.number),
  );
  const pictures = useEnvironmentQuery(
    revisionedQuery(
      previewVersionEnvironment.list({ environmentId, input: { threadId, includeDesign: true } }),
      `studio:${newest}`,
    ),
  );
  const picture = pictures.data?.versions.find((version) => version.source?.snapshotId === id);
  const open = features.design
    ? () => {
        openDesignVersion(threadRef, id);
        onOpenThread(threadId, "design");
      }
    : undefined;
  const revise =
    compose && reviser && !disabled
      ? () => compose({ role: reviser, text: gt`Revise D${{ number }}: ` })
      : undefined;
  const menu = cardMenu(
    [
      ...(open ? [{ id: "open", label: gt`Open D${{ number }}`, run: open }] : []),
      { id: "chat", label: gt`Open chat`, run: () => onOpenThread(threadId) },
      ...(revise ? [{ id: "revise", label: gt`Revise D${{ number }}`, run: revise }] : []),
    ],
    gt`Design D${{ number }}`,
  );
  // The server names an unnamed design after its number.
  const name = title && title !== `D${number}` ? title : gt`Design D${{ number }}`;
  return (
    <div role="group" data-studio-card="design" {...menu}>
      <CardShot
        threadRef={threadRef}
        versionId={picture?.id ?? null}
        icon={<PaletteIcon aria-hidden />}
        onOpen={open}
      />
      <div data-studio-card-body="">
        <p data-studio-card-title="">
          <Badge variant="you">D{number}</Badge>
          <span dir="auto">{name}</span>
        </p>
        <div data-studio-card-actions="">
          {open && (
            <Button size="xs" variant="outline" onClick={open}>
              {gt`Open D${{ number }}`}
            </Button>
          )}
          {compose && reviser && (
            <Button size="xs" variant="ghost-muted" disabled={!revise} onClick={revise}>
              <PencilLineIcon aria-hidden />
              {gt`Revise D${{ number }}`}
            </Button>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}

interface PreviewProps {
  readonly source: StudioSource;
  readonly post: StudioPost;
  readonly work: PostWork;
  /** What the person can do with the chat's current work, under its picture or alone. */
  readonly children?: ((page: CompletedPage | null) => ReactNode) | undefined;
}

/** The page a finished post built. Work without one shows only its actions. */
export function StudioPreviewCard({ source, post, work, children }: PreviewProps) {
  const { environmentId, threadId } = source;
  const { versions } = usePreviewVersions(scopeThreadRef(environmentId, threadId));
  const version = postVersion(versions, post, work);
  // Approving acts on the branch as it is now, and an open page shows only that too.
  const current = isCurrentWork(versions, work);
  if (version) {
    return (
      <PageCard source={source} design={work.design} version={version}>
        {current ? children : undefined}
      </PageCard>
    );
  }
  return current && post.files?.length ? (
    <PageCard source={source} design={work.design} version={null}>
      {children}
    </PageCard>
  ) : null;
}

function PageCard({
  source,
  design,
  version,
  children,
}: Pick<PreviewProps, "source" | "children"> & {
  readonly design: Design | undefined;
  readonly version: PreviewVersion | null;
}) {
  const gt = useGT();
  const { environmentId, threadId, onOpenThread } = source;
  const threadRef = scopeThreadRef(environmentId, threadId);
  usePreviewSession(threadRef);
  const state = useThreadPreviewState(threadRef);
  const base = useEnvironmentHttpBaseUrl(environmentId);
  const features = useFeatures(environmentId);
  const { versions } = usePreviewVersions(threadRef);
  const page = version ? null : livePage(state, null);
  const { liveTabs } = indexPreviewVersions(
    versions,
    state,
    base === null ? null : (URL.parse(base)?.origin ?? null),
  );
  const live = version ? liveTabs.get(version.tabId)?.id === version.id : page !== null;
  const tabId = live ? (version ?? page)!.tabId : null;
  if (!version && !page) return children?.(null);
  // Teammates get an open page's port and path. Its address can hold a signature or a token.
  const actions = children?.(
    version ?? (page && { version: null, root: page.root, route: page.route, port: page.port }),
  );

  const show = () => {
    const panels = useRightPanelStore.getState();
    if (tabId !== null) {
      setActivePreviewTab(threadRef, tabId);
      panels.openBrowser(threadRef, tabId);
    } else if (version) {
      panels.openSnapshot(threadRef, { versionId: version.id, version: version.version }, false);
    }
    onOpenThread(threadId, "preview");
  };
  const compare =
    design && features.design
      ? () => {
          useStudioCompare.setState({
            request: {
              threadKey: scopedThreadKey(threadRef),
              snapshotId: design.id,
              page: version ?? (tabId === null ? null : { tabId }),
            },
          });
          show();
        }
      : undefined;
  const compareLabel = design && gt`Compare vs D${{ number: design.number }}`;
  // Never the whole address: its query can hold a secret.
  const place = versionPage((version ?? page)!);
  const address = (place.origin ?? "") + place.path;
  const menu = cardMenu(
    [
      { id: "open", label: gt`Open Preview`, run: show },
      { id: "chat", label: gt`Open chat`, run: () => onOpenThread(threadId) },
      ...(compare && compareLabel ? [{ id: "compare", label: compareLabel, run: compare }] : []),
    ],
    gt`Preview`,
  );
  return (
    <div role="group" data-studio-card="preview" {...menu}>
      <CardShot
        threadRef={threadRef}
        versionId={version?.id ?? null}
        icon={<AppWindowIcon aria-hidden />}
        onOpen={show}
      />
      <div data-studio-card-body="">
        <p data-studio-card-title="">
          {live ? (
            <Badge variant="ok">{gt({ context: "a page that is open and running" })`Live`}</Badge>
          ) : (
            <Badge variant="chip">
              {gt({ context: "a preview version kept for later" })`Saved`}
            </Badge>
          )}
          <span>{version ? gt`Version ${{ number: version.version }}` : gt`Preview`}</span>
        </p>
        <p dir="ltr" data-studio-card-meta="">
          {address}
        </p>
        <div data-studio-card-actions="">
          <Button size="xs" variant="outline" onClick={show}>
            {gt`Open Preview`}
          </Button>
          {compare && (
            <Button size="xs" variant="ghost-muted" onClick={compare}>
              <Columns2Icon aria-hidden />
              {compareLabel}
            </Button>
          )}
          {!version && tabId !== null && <SavePicture threadRef={threadRef} tabId={tabId} />}
        </div>
      </div>
      {actions && <div data-studio-card-footer="">{actions}</div>}
    </div>
  );
}

/** A page nobody has captured has no picture to show or compare. */
function SavePicture({
  threadRef,
  tabId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
}) {
  const gt = useGT();
  // The card shows the new version by itself once the list has it.
  const { blocked, saving, error, save } = useSaveLivePage(threadRef, tabId, () => {});
  if (blocked !== null) return null;
  return (
    <>
      <Button size="xs" variant="ghost-muted" disabled={saving} onClick={() => void save()}>
        {saving ? gt`Saving…` : gt`Save picture`}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      )}
    </>
  );
}

/** A pull request some chat of the project opened or linked. */
export function StudioPullRequestCard({
  source,
  pullRequest: { link, threadTitle },
  reviewer,
  disabled,
}: {
  readonly source: StudioSource;
  readonly pullRequest: StudioPullRequest;
  readonly reviewer: ProjectRole | undefined;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId, threadId, onOpenThread, compose } = source;
  const openLink = useOpenPrLink(scopeThreadRef(environmentId, threadId));
  const summary =
    useLinkedThreadPullRequestSummary(environmentId, projectId, link) ?? link.snapshot;
  const { number, url } = link;
  const state =
    summary && resolvePullRequestState({ ...summary, isDraft: summary.isDraft ?? false }, m);
  const checks =
    summary?.state === "open" && summary.checksState
      ? pullRequestChecksStatePresentation(summary.checksState, m)
      : null;
  function open(event: MouseEvent<HTMLElement>) {
    if (openLink(event, url)) onOpenThread(threadId, "pull-request");
  }
  return (
    <div
      role="group"
      data-studio-card="pull-request"
      aria-label={gt`Pull request #${{ number }}`}
      onKeyDown={openContextMenuFromKeyboard}
      onContextMenu={(event) => {
        event.preventDefault();
        void showPullRequestLinkContextMenu({
          url,
          openLabel: gt`Open in browser`,
          position: { x: event.clientX, y: event.clientY },
          source: contextMenuSourceOf(event),
        });
      }}
    >
      <div data-studio-card-body="">
        <p data-studio-card-title="">
          <a href={url} target="_blank" rel="noopener noreferrer" onClick={open}>
            <span data-studio-card-number="">#{number}</span>{" "}
            <bdi>{summary?.title ?? link.repository}</bdi>
          </a>
        </p>
        <p data-studio-card-meta="">
          {state && (
            <span>
              <state.Icon aria-hidden className={state.toneClassName} />
              {state.label}
            </span>
          )}
          {checks && (
            <span>
              <checks.Icon aria-hidden className={checks.toneClassName} />
              {checks.label}
            </span>
          )}
          {summary && <code dir="ltr">{summary.headBranch}</code>}
          <span dir="auto">{gt`From ${{ chat: threadTitle }}`}</span>
        </p>
        <div data-studio-card-actions="">
          <Button size="xs" variant="outline" onClick={open}>
            {gt`Open PR`}
            <ArrowUpRightIcon aria-hidden />
          </Button>
          {compose && reviewer && summary?.state !== "merged" && summary?.state !== "closed" && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={disabled}
              onClick={() =>
                // The title is left out: an @ in it would be read as another teammate.
                compose({
                  role: reviewer,
                  text: gt`Review pull request #${{ number }}: ${{ url }}`,
                })
              }
            >
              <SendIcon aria-hidden />
              {gt`Send to @${{ role: reviewer.name }}`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
