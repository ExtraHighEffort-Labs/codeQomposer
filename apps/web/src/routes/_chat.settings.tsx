import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  Outlet,
  createFileRoute,
  useLocation,
  useMatches,
  useRouter,
} from "@tanstack/react-router";
import { use, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { supportsAutoCollaborate } from "@t3tools/client-runtime/state/auto-collaborate";
import type { ServerConfig } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowLeftIcon, MenuIcon } from "lucide-react";
import { Button } from "../components/ui/button";

import { AppRouteModal, AppRouteModalBack, AppRouteModalClose } from "../components/AppRouteModal";
import { WorkspaceNavigation } from "../components/sidebar/WorkspaceNavigationContext";
import { getAppModalReturnThreadTarget } from "../components/sidebar/mainAppLocation";
import { useQuietThreadShell } from "../state/entities";
import { SettingsFeatureGate } from "../components/settings/SettingsFeatureGate";
import { SettingsFrameProvider } from "../components/settings/SettingsFrameContext";
import {
  SettingsSidebarNav,
  type SettingsNavSheet,
} from "../components/settings/SettingsSidebarNav";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useEnvironments } from "../state/environments";
import { SettingsScopeNotice } from "../components/settings/SettingsScopeNotice";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../components/settings/SettingsScopeBar";
import {
  SettingsPageContainer,
  settingsPageLabel,
  SettingsLoadingNotice,
} from "../components/settings/settingsLayout";
import {
  redirectSettingsEntry,
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "../components/settings/settingsScopeNavigation";
import {
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  settingsPlace,
} from "../components/settings/settingsSearch";

// Below this width settings.css turns the navigation into a sheet over the page.
const SETTINGS_SHEET_QUERY = "(width < 620px)";

// Read the page that owns the outlet. The pending URL may already name a different workspace.
function useSettingsPage() {
  return useMatches({
    structuralSharing: true,
    select: (matches) => {
      const page = matches.at(-1);
      const pathname = page?.pathname ?? "/settings";
      const view = page && "view" in page.search ? page.search.view : undefined;
      const overview =
        pathname === "/settings/providers" && (view === "usage" || view === "limits") ? view : null;
      return { pathname, overview };
    },
  });
}

function SettingsScopeBoundary({ children }: { children: ReactNode }) {
  const { scope, connectedEnvironments, configPending } = useSettingsScope();
  const { environments } = useEnvironments();
  const gt = useGT();
  const m = useMessages();
  const { pathname, overview } = useSettingsPage();
  const hash = useLocation({
    select: (location) => (location.pathname === pathname ? location.hash : ""),
  });
  const searchTarget = hash ? getSettingsSearchTargetScope(hash) : null;
  const supportsTarget = searchTarget?.agentFeedbackOnly
    ? (config: Pick<ServerConfig, "environment"> | null) =>
        config?.environment.capabilities.agentFeedback === true
    : searchTarget?.autoCollaborateOnly
      ? supportsAutoCollaborate
      : null;
  const capabilityAvailability = supportsTarget
    ? {
        eligibleEnvironmentIds: environments
          .filter(
            ({ connection, serverConfig }) =>
              connection.phase === "connected" && supportsTarget(serverConfig),
          )
          .map((environment) => environment.environmentId),
        isTargetAvailable:
          connectedEnvironments.length > 0 &&
          connectedEnvironments.every(({ serverConfig }) => supportsTarget(serverConfig)),
      }
    : null;
  const targetAvailability =
    capabilityAvailability ??
    (searchTarget?.requiresThreadAutoSettlement
      ? getThreadAutoSettlementSearchAvailability(environments, scope)
      : null);
  if (
    scope.kind !== "unavailable" &&
    !configPending &&
    searchTarget &&
    targetAvailability &&
    !targetAvailability.isTargetAvailable
  ) {
    return (
      <SettingsScopeNotice
        target="environment"
        targetId={hash}
        eligibleEnvironmentIds={targetAvailability.eligibleEnvironmentIds}
      >
        {targetAvailability.eligibleEnvironmentIds.length > 0
          ? gt`${{ title: m(searchTarget.title) }} requires a supporting environment. Choose one to continue.`
          : gt`${{ title: m(searchTarget.title) }} requires a supporting environment. Connect or update an environment to continue.`}
      </SettingsScopeNotice>
    );
  }
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    !isSettingsSearchScopeAvailable(searchTarget.scope, scope.kind)
  ) {
    const target =
      searchTarget.scope === "environment" ||
      searchTarget.scope === "project" ||
      searchTarget.scope === "checkout"
        ? searchTarget.scope
        : "all";
    return (
      <SettingsScopeNotice target={target} targetId={hash}>
        {gt`${{ title: m(searchTarget.title) }} is not available for the selected target. Choose its owning scope to continue.`}
      </SettingsScopeNotice>
    );
  }
  // Scheduled tasks shows disconnected machines itself and must keep an open editor's draft.
  if (
    SETTINGS_DEVICE_ONLY_PATHS.has(pathname) ||
    pathname === "/settings/projects" ||
    pathname === "/settings/scheduled-tasks" ||
    overview
  ) {
    return children;
  }
  if (scope.kind === "unavailable")
    return (
      <SettingsPageContainer>
        <p className="mh-set-empty">{scope.message}</p>
      </SettingsPageContainer>
    );
  if (scope.kind === "environment" && configPending) {
    return (
      <SettingsPageContainer>
        <SettingsLoadingNotice />
      </SettingsPageContainer>
    );
  }
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="mh-set-empty">
          <T>
            Reconnect <Var>{scope.label}</Var> to change its settings.
          </T>
        </p>
      </SettingsPageContainer>
    );
  }
  return children;
}

function SettingsBack() {
  const target = getAppModalReturnThreadTarget();
  const thread = useQuietThreadShell(target?.kind === "server" ? target.threadRef : null);
  return <AppRouteModalBack destination={thread?.title} />;
}

function SettingsContentLayout() {
  const navigation = use(WorkspaceNavigation);
  const gt = useGT();
  const m = useMessages();
  const contentArea = workspaceAreaProps("settings", 1, gt`Settings content`);
  const navPathname = useLocation({ select: (location) => location.pathname });
  const { pathname, overview } = useSettingsPage();
  const pageHash = useLocation({
    select: (location) => (location.pathname === pathname ? location.hash : ""),
  });
  const { search, environment } = useSettingsScope();
  const contentScopeKey =
    pathname === "/settings/diagnostics" || (pathname === "/settings/providers" && !overview)
      ? environment?.environmentId
      : JSON.stringify(search);
  const [restoreSignal, setRestoreSignal] = useState(0);
  const [backHost, setBackHost] = useState<HTMLDivElement | null>(null);
  const [resultsHost, setResultsHost] = useState<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a confirmed restore replaces the dialog's focus target with a fresh page
  useEffect(() => {
    if (restoreSignal > 0) pageRef.current?.querySelector<HTMLElement>(".mh-set-head h1")?.focus();
  }, [restoreSignal]);
  const isNarrow = useMediaQuery(SETTINGS_SHEET_QUERY);
  const [requestedSheet, setRequestedSheet] = useState<SettingsNavSheet>("closed");
  const sheet = isNarrow ? requestedSheet : "closed";
  const openNavRef = useRef<HTMLButtonElement>(null);
  const navId = useId();
  const handleSheetChange = (next: SettingsNavSheet) => {
    setRequestedSheet(isNarrow ? next : "closed");
    if (next !== "closed" || sheet === "closed") return;
    // The page stays inert until the sheet is gone. A row that search opened keeps the focus.
    requestAnimationFrame(() => {
      const main = openNavRef.current?.closest(".mh-set-main");
      if (!main?.contains(document.activeElement)) openNavRef.current?.focus();
    });
  };
  const pageLabel = m(settingsPageLabel(pathname));
  // Which way along the list the page shown now was reached, so it comes in from that side.
  const place = useLocation({
    select: ({ hash, state }) => settingsPlace(pathname, hash || state.settingsSectionTarget),
  });
  const [reached, setReached] = useState({ place, from: 1 });
  if (reached.place !== place) setReached({ place, from: place > reached.place ? 1 : -1 });

  return (
    <AppRouteModal label={gt`Settings`} presentation="page">
      {navigation}
      <div className="mh-set">
        <SettingsSidebarNav
          resultsHost={resultsHost}
          backHost={backHost}
          id={navId}
          pathname={navPathname}
          sheet={sheet}
          onSheetChange={handleSheetChange}
          head={
            <div className="mh-set-nav-head drag-region">
              {sheet === "closed" ? (
                <SettingsBack />
              ) : (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  className="min-w-0"
                  aria-label={gt`Back to ${{ page: pageLabel }}`}
                  onClick={() => handleSheetChange("closed")}
                >
                  <ArrowLeftIcon aria-hidden />
                  <span className="truncate">{pageLabel}</span>
                </Button>
              )}
            </div>
          }
        />
        <div
          {...contentArea}
          inert={sheet !== "closed"}
          className="mh-set-main"
          style={{ "--motion-from-y": reached.from } as CSSProperties}
        >
          <div className="mh-set-bar drag-region wco:pr-(--workspace-native-controls-inset)">
            <div className="mh-set-bar-open">
              <Button
                ref={openNavRef}
                size="sm"
                variant="ghost"
                aria-expanded={sheet !== "closed"}
                aria-controls={navId}
                onClick={() => handleSheetChange("list")}
              >
                <MenuIcon aria-hidden />
                <span className="sr-only">
                  <T>All settings</T>{" "}
                </span>
                <span className="truncate">{pageLabel}</span>
              </Button>
            </div>
            <div className="mh-set-bar-open" ref={setBackHost} />
            <div className="mh-set-bar-close">
              <AppRouteModalClose />
            </div>
          </div>
          <SettingsFrameProvider
            value={{ remountPage: () => setRestoreSignal((value) => value + 1) }}
          >
            <div ref={pageRef} className="mh-set-body">
              <div ref={setResultsHost} className="mh-set-results-host" />
              <SettingsScopeBoundary key={`${contentScopeKey}:${restoreSignal}`}>
                <SettingsFeatureGate pathname={pathname} hash={pageHash}>
                  <Outlet />
                </SettingsFeatureGate>
              </SettingsScopeBoundary>
            </div>
          </SettingsFrameProvider>
        </div>
      </div>
    </AppRouteModal>
  );
}

function SettingsRouteLayout() {
  const rawSearch = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const { pathname, overview } = useSettingsPage();
  return (
    <SettingsScopeProvider
      search={rawSearch}
      singleEnvironment={
        (pathname === "/settings/providers" && !overview) ||
        pathname === "/settings/secrets" ||
        pathname === "/settings/features" ||
        pathname === "/settings/knowledge"
      }
      deviceOnly={SETTINGS_DEVICE_ONLY_PATHS.has(pathname)}
      onChange={(next) => {
        // Send every axis so retain middleware recognizes "all" as an explicit target.
        // Read at call time: subscribing would hand every scope consumer a new context value on
        // each click. A pending navigation's target wins over the page still on screen.
        const target = router.state.location.pathname;
        void navigate({
          to: target,
          search: () => ({
            ...(overview && target === pathname ? { view: overview } : {}),
            // Without it the Archive address redirects to the conversation history.
            ...(target === "/settings/archived" ? { manage: true } : {}),
            project: next.project,
            machine: next.machine,
            checkout: next.checkout,
          }),
          hash: "",
          resetScroll: false,
        });
      }}
    >
      <SettingsContentLayout />
    </SettingsScopeProvider>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: validateSettingsRouteSearch,
  search: { middlewares: [retainSettingsScope] },
  beforeLoad: redirectSettingsEntry,
  component: SettingsRouteLayout,
});
