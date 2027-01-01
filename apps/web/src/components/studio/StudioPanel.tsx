import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ProjectRole,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { trackRequiredChunkLoad } from "~/lib/chunkReloadGuard";
import { lazyPanel } from "~/lib/lazyPanel";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useServerConfigs,
} from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useFeatures } from "~/state/features";
import { useEnvironmentScope } from "~/state/session";
import { isElectron } from "~/env";
import { loadPullRequestDetailPanel } from "../chat/rightPanelSurfacePreload";
import { DesignStudioProvider } from "../design/DesignStudioProvider";
import { useDesignStudio } from "../design/useDesignStudio";
import { getConfiguredPreviewUrls } from "../preview/previewEmptyStateLogic";
import { PreviewVersionsContext, PreviewVersionsProvider } from "../preview/PreviewVersions";
import { PreviewVersionSurface } from "../preview/PreviewVersionSurface";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailGhost } from "../pullRequest/PullRequestGhosts";
import { useRoleModel } from "../roles/useRoleModel";
import { Button } from "../ui/button";
import type { BesideKind } from "./studioCards.logic";
import { useStudioCompare } from "./StudioCards";
import type { OpenStudioThread, StudioCompose } from "./StudioReferences";

const DesignPanel = lazyPanel(async () => ({
  default: (await import("../design/DesignPanel")).DesignPanel,
}));
const PreviewPanel = lazyPanel(async () => ({
  default: (await import("../preview/PreviewPanel")).PreviewPanel,
}));
const PullRequestDetailPanel = lazy(() => trackRequiredChunkLoad(loadPullRequestDetailPanel));

export type BesideSurface = Extract<RightPanelSurface, { kind: BesideKind }>;

/** The button that opened it can be under it now. */
const focusOnOpen = (node: HTMLElement | null) => node?.focus({ preventScroll: true });

interface StudioPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: BesideSurface;
  /** The role this chat belongs to, unless it is an ordinary chat of the project. */
  readonly role: ProjectRole | undefined;
  /** It covers the Team chat, on a window too narrow for both. */
  readonly covers: boolean;
  /** Opens other work from here, while the Team chat's own controls are covered. */
  readonly browse: ReactNode;
  readonly compose: StudioCompose;
  readonly onOpenThread: OpenStudioThread;
  readonly onClose: () => void;
}

/**
 * A chat's own Design, Preview or pull request tab, beside the Team chat. It reads and changes the
 * same tab the chat shows. Requests to the agent go to the Team chat's composer, unsent.
 */
export function StudioPanel(props: StudioPanelProps) {
  return <Panel key={scopedThreadKey(props.threadRef)} {...props} />;
}

function Panel({
  threadRef,
  projectId,
  surface,
  role,
  covers,
  browse,
  compose,
  onOpenThread,
  onClose,
}: StudioPanelProps) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const [compareHost, setCompareHost] = useState<HTMLElement | null>(null);
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const features = useFeatures(environmentId);
  const config = useServerConfigs().get(environmentId);
  const phase = useEnvironment(environmentId)?.connection.phase;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const model = useRoleModel(environmentId, projectId, shell?.modelSelection ?? null);
  const waiting = shell !== null && resolveThreadRequest(shell) !== null;
  const { studio } = useDesignStudio({
    offered: config?.environment.capabilities.designMode === true,
    enabled: features.design,
    threadRef,
    started: true,
    main: false,
    canOperate,
    draftTarget: threadRef,
    stored: shell?.design,
    runs: projection?.runs,
    activeRunId: projection
      ? (deriveThreadStructureRuntime(projection)?.activeRunId ?? null)
      : null,
    provider: model.entry ?? null,
    providers: model.entries,
    storedInstanceId: shell?.modelSelection.instanceId ?? null,
    severalModels: false,
    offline: phase !== undefined && phase !== "connected",
    hasGit: true,
    editingQueued: false,
    tabOpen: surface.kind === "design",
    sheet: covers,
  });
  const ask = (text: string) => compose({ ...(role && { role }), text });
  const chat: ComponentProps<typeof DesignStudioProvider>["chat"] = {
    maximized: false,
    waiting,
    needsChat: null,
    ask: (text) => {
      ask(text);
      return true;
    },
    returnToChat: onClose,
    buildBlock: waiting ? gt`Answer the agent's request in the chat first.` : null,
    // A Team message carries no design and puts a Design role back in Design, where nothing builds.
    buildHereBlock: gt`No teammate can be sent this design. Choose Open chat to build it there.`,
    startCode: async () => onOpenThread(threadId),
    review: () => onOpenThread(threadId, "diff"),
  };
  const title =
    surface.kind === "design"
      ? gt({ context: "right panel tab: visual prototype" })`Design`
      : surface.kind === "pull-request"
        ? gt`Pull request #${{ number: surface.number }}`
        : gt`Preview`;
  return (
    <aside
      data-studio-beside=""
      aria-label={title}
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof Element) ||
          event.target.closest("input, textarea, [contenteditable=true], [role=dialog], dialog")
        )
          return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header data-studio-beside-bar="">
        <h2>
          <span>{title}</span>
          {(role?.name ?? shell?.title) && <span dir="auto">{role?.name ?? shell?.title}</span>}
        </h2>
        <Button size="xs" variant="ghost-muted" onClick={() => onOpenThread(threadId)}>
          {gt`Open chat`}
          <ArrowUpRightIcon aria-hidden />
        </Button>
        <Button size="icon-sm" variant="ghost-muted" aria-label={gt`Close`} onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
        {covers && browse}
      </header>
      <div data-studio-beside-page="" ref={setCompareHost}>
        <DesignStudioProvider studio={studio} chat={chat}>
          <PreviewVersionsProvider
            threadRef={threadRef}
            panelSheet={false}
            canOperate={canPreview}
            projectName={project?.title ?? gt`Project`}
            threadTitle={role?.name ?? shell?.title ?? ""}
            agentLabel={null}
            // Notes carry pictures, which a Team message cannot. The chat's own tab takes them.
            onFeedback={null}
            onSubmitFeedback={null}
            compareHost={compareHost}
          >
            <PendingCompare threadRef={threadRef} />
            <Surface
              threadRef={threadRef}
              projectId={projectId}
              surface={surface}
              previewUrls={getConfiguredPreviewUrls(project?.scripts)}
              onClose={onClose}
            />
          </PreviewVersionsProvider>
        </DesignStudioProvider>
      </div>
    </aside>
  );
}

/**
 * Starts the comparison a card asked for, which only this chat's versions can show. Opening
 * anything else from the Team chat ends one, since it would cover that.
 */
function PendingCompare({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const threadKey = scopedThreadKey(threadRef);
  const request = useStudioCompare((state) =>
    state.request?.threadKey === threadKey ? state.request : null,
  );
  const { compareDesign: compare, endCompare } = use(PreviewVersionsContext) ?? {};
  const opened = useRightPanelStore((state) => state.userActionRevisionByThreadKey[threadKey] ?? 0);
  const handled = useRef(opened);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a request made in the Team chat, outside this chat's provider, once
  useEffect(() => {
    if (request && compare) {
      // Asking for it also opened its page.
      handled.current = opened;
      useStudioCompare.setState({ request: null });
      compare(request.snapshotId, request.page ?? undefined);
    } else if (handled.current !== opened) {
      handled.current = opened;
      endCompare?.();
    }
  }, [request, compare, endCompare, opened]);
  return null;
}

function Surface({
  threadRef,
  projectId,
  surface,
  previewUrls,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: BesideSurface;
  readonly previewUrls: ReturnType<typeof getConfiguredPreviewUrls>;
  readonly onClose: () => void;
}) {
  switch (surface.kind) {
    case "design":
      return <DesignPanel visible />;
    case "snapshot":
      return (
        <PreviewVersionSurface threadRef={threadRef} visible surface={surface} onClose={onClose} />
      );
    case "preview":
      return (
        <PreviewVersionSurface threadRef={threadRef} visible surface={surface} onClose={onClose}>
          {(covered) => (
            <PreviewPanel
              mode="embedded"
              threadRef={threadRef}
              tabId={surface.resourceId}
              configuredUrls={previewUrls}
              visible={!covered}
            />
          )}
        </PreviewVersionSurface>
      );
    case "pull-request":
      return <PullRequest threadRef={threadRef} projectId={projectId} surface={surface} />;
  }
}

function PullRequest({
  threadRef,
  projectId,
  surface,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly surface: Extract<BesideSurface, { kind: "pull-request" }>;
}) {
  const shell = useQuietThreadShell(threadRef);
  const environmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? threadRef.environmentId;
  return (
    <Suspense fallback={<PullRequestDetailGhost />}>
      <PullRequestDetailPanel
        key={surface.id}
        environmentId={environmentId}
        threadRef={threadRef}
        shortcutsEnabled
        getShortcutContext={() => ({
          terminalFocus: false,
          terminalOpen: false,
          previewFocus: false,
          previewOpen: false,
          isWeb: !isElectron,
          isDesktop: isElectron,
        })}
        reference={{
          projectId: surface.projectId as ProjectId,
          ...(surface.host ? { host: surface.host } : {}),
          repository: surface.repository,
          number: surface.number,
        }}
        initialTab={surface.detailTab ?? "summary"}
        revealUrl={surface.revealUrl}
        onRevealSettled={(url) =>
          useRightPanelStore.getState().settlePullRequestReveal(threadRef, surface.id, url)
        }
        onTabChange={(tab) =>
          useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab)
        }
        onSelectPullRequest={(reference) =>
          useRightPanelStore.getState().openPullRequest(threadRef, {
            ...(surface.environmentId === undefined
              ? {}
              : { environmentId: surface.environmentId }),
            projectId: reference.projectId,
            repository: reference.repository,
            number: reference.number,
            ...(reference.host ? { host: reference.host } : {}),
          })
        }
        context={pullRequestPanelContext({ ...shell, projectId }, surface)}
        composerDraftTarget={threadRef}
        onBack={undefined}
      />
    </Suspense>
  );
}
