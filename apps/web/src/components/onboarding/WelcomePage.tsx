import { codeQomposerVersionName } from "@t3tools/shared/releaseResource";
import { APP_BASE_NAME, APP_VERSION } from "../../branding";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId, ScopedProjectRef } from "@t3tools/contracts";
import {
  AuthOrchestrationOperateScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
} from "@t3tools/contracts";
import { Link, useBlocker } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  ChevronDownIcon,
  CircleDashedIcon,
  HistoryIcon,
  LifeBuoyIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { T, useGT, Var, plural, part } from "gt-react";
import { lazy, Suspense, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { isElectron } from "../../env";
import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { FeatureChecklist } from "../features/FeatureChecklist";
import { BetaPrivacy } from "../settings/BetaPrivacy";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { completeOnboarding } from "../../onboarding/firstRun";
import { resolveWelcomeProfile } from "../../onboarding/firstRun.logic";
import {
  onboardingProjectKey,
  splitOnboardingProjectPath,
  welcomeFolderProblem,
  welcomeWorkspaceKey,
} from "../../onboarding/projectImport.logic";
import { welcomeFinish, welcomeOffersPairing } from "../../onboarding/welcomePage.logic";
import {
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  legacyWelcomeFolderKey,
  welcomeFolderKey,
  welcomeImportSelectionKey,
  welcomeImportToastId,
} from "../../onboarding/welcomeState";
import { useAllEnvironmentShellsBootstrapped, useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId, useEnvironmentIdentities } from "../../state/environments";
import { useProjectScans } from "../../onboarding/useProjectScans";
import { primaryServerWelcomeAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { cn } from "../../lib/utils";
import { WelcomeAgents, useWelcomeAgents } from "./WelcomeAgents";
import { WelcomeArt } from "./WelcomeArt";
import {
  type WelcomeImportOutcome,
  WelcomeRepository,
  useProjectImport,
} from "./WelcomeRepository";

/** First run for one computer. Only Start opens a project or imports its history. */
export function WelcomePage({
  environmentId,
  onDone,
  onCancel,
  reviewProjects = false,
  setupInstanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  // Leaves without importing or finishing setup, such as back to Settings.
  readonly onCancel?: (() => void) | undefined;
  readonly reviewProjects?: boolean;
  // The agent a chat banner's Set up opens this page to set up.
  readonly setupInstanceId?: ProviderInstanceId | undefined;
}) {
  const environments = useEnvironmentIdentities();
  const gt = useGT();
  const uid = useId();
  const hintRef = useRef<HTMLParagraphElement>(null);
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`this computer`;
  const agents = useWelcomeAgents(environmentId);
  const agentReady = agents.readyCount > 0;
  const [storedFolder, storeFolder] = useLocalStorage(
    welcomeFolderKey(environmentId),
    getLocalStorageItem(legacyWelcomeFolderKey(environmentId), Schema.String) ?? "",
    Schema.String,
  );
  const [folder, setFolder] = useState(storedFolder);
  // The folder as of the last Enter, blur or Browse; typing alone confirms nothing.
  const [committedFolder, setCommittedFolder] = useState(storedFolder);
  const [folderError, setFolderError] = useState<string | null>(null);
  const chooseFolder = (value: string) => {
    setFolder(value);
    storeFolder(value);
    setFolderError(null);
    if (value.trim().length === 0) setCommittedFolder("");
  };
  const commitFolder = (value: string) => {
    setCommittedFolder(value);
    if (welcomeFolderProblem(value, true) === "relative") {
      setFolderError(gt`Enter the full path to an existing repository folder.`);
    }
  };
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const showPairing = welcomeOffersPairing({
    isPrimary,
    canReadAccess: useEnvironmentScope(environmentId, AuthAccessReadScope),
    canWriteAccess: useEnvironmentScope(environmentId, AuthAccessWriteScope),
    policy: agents.serverConfig?.managedPolicy,
  });
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const projects = useProjects();
  const serverWelcome = useAtomValue(primaryServerWelcomeAtom);
  const profile = resolveWelcomeProfile({
    bootstrapped,
    environmentId,
    projects,
    bootstrapProjectId: serverWelcome?.bootstrapProjectCreated
      ? (serverWelcome.bootstrapProjectId ?? null)
      : null,
  });
  const [storedSelection, storeSelection] = useLocalStorage(
    welcomeImportSelectionKey(environmentId),
    null,
    StoredWelcomeImportSelection,
  );
  const canWrite = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Agent history is read only after the user asks: a scan, saved picks or the Settings import shortcut.
  const [scanRequested, setScanRequested] = useState(
    () => reviewProjects || (storedSelection !== null && !storedSelection.optedOut),
  );
  const [scan] = useProjectScans(scanRequested && canWrite ? [environmentId] : []);
  // The page keeps its own copy, so a failed write (a full quota) cannot undo a choice.
  const [importSelection, setImportSelectionState] = useState(storedSelection);
  const setImportSelection = (next: WelcomeImportSelection | null) => {
    setImportSelectionState(next);
    storeSelection(next);
  };
  const [isImporting, setIsImporting] = useState(false);
  // True from Start until the landing; leaving earlier would drop the import or the landing.
  const holdPageRef = useRef(false);
  useBlocker({
    shouldBlockFn: () => {
      if (!holdPageRef.current) return false;
      toastManager.add({
        id: "welcome-finishing",
        type: "info",
        title: gt`Finishing setup`,
        description: gt`One moment.`,
      });
      return true;
    },
    // Electron cancels a quit silently when unload is blocked. A later visit resumes the import.
    enableBeforeUnload: false,
  });
  const finishingPromiseRef = useRef<Promise<boolean> | null>(null);
  // An earlier visit's warning may say its unfinished picks are kept.
  const [resumedPicks] = useState(storedSelection !== null);
  // Starting before the project list loads keeps saved picks, such as an import a quit cut short.
  // So does opening one folder, which leaves the picks for later.
  const keepChoicesRef = useRef(false);
  const completionErrorToastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const finish = (projectRef: ScopedProjectRef | undefined, outcome: WelcomeImportOutcome) => {
    if (finishingPromiseRef.current !== null) return finishingPromiseRef.current;
    if (completionErrorToastIdRef.current !== null) {
      toastManager.close(completionErrorToastIdRef.current);
      completionErrorToastIdRef.current = null;
    }

    holdPageRef.current = true;
    const completion = completeOnboarding()
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(projectRef);
        if (!keepChoicesRef.current) setImportSelection(outcome.remainingSelection);
        storeFolder("");
        const warningToastId = welcomeImportToastId(environmentId);
        if (outcome.warning) {
          toastManager.add({
            id: warningToastId,
            type: "warning",
            title: gt`Some history was not imported`,
            description: outcome.warning,
            timeout: 0,
          });
        } else {
          if (outcome.imported || (resumedPicks && !keepChoicesRef.current)) {
            toastManager.close(warningToastId);
          }
          if (outcome.importedThreadCount > 0) {
            toastManager.add({
              type: "success",
              title: gt`${plural(
                { count: outcome.importedThreadCount },
                {
                  one: part`Imported ${{ count: outcome.importedThreadCount }} thread`,
                  other: part`Imported ${{ count: outcome.importedThreadCount }} threads`,
                },
              )}`,
            });
          }
        }
        return true;
      })
      .catch(() => {
        holdPageRef.current = false;
        const errorToast = {
          type: "error",
          title: gt`Could not finish setup`,
          description: gt`Your settings could not be saved. Try again.`,
        } as const;
        if (completionErrorToastIdRef.current === null) {
          completionErrorToastIdRef.current = toastManager.add(errorToast);
        } else {
          toastManager.update(completionErrorToastIdRef.current, errorToast);
        }
        return false;
      })
      .finally(() => {
        if (finishingPromiseRef.current === completion) {
          finishingPromiseRef.current = null;
        }
      });
    finishingPromiseRef.current = completion;
    return completion;
  };
  const projectImport = useProjectImport({
    scan,
    canWrite,
    importSelection,
    onImportSelectionChange: setImportSelection,
    isImporting,
    setIsImporting,
    holdPageRef,
    onDone: finish,
    onFolderError: setFolderError,
  });
  // Without import permission, starting simply skips the projects.
  const selected = projectImport.canWrite ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const start = () => {
    const path = folder.trim();
    if (path) {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
        setFolderError(gt`This connection cannot add projects.`);
        return;
      }
      if (welcomeFolderProblem(path, true) === "relative") {
        setFolderError(gt`Enter the full path to an existing repository folder.`);
        return;
      }
      setFolderError(null);
      keepChoicesRef.current = true;
      void projectImport.runImport(
        [
          {
            path,
            title: splitOnboardingProjectPath(path).name,
            key: onboardingProjectKey(environmentId, path),
            environmentId,
            sources: [],
            threadCount: 0,
            lastActiveAt: null,
            alreadyImported: false,
          },
        ],
        false,
      );
      return;
    }
    keepChoicesRef.current = scanRequested && !scan?.data;
    if (selected.length === 0) {
      projectImport.finishAfterImport();
      return;
    }
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  };
  const cancelable = onCancel !== undefined;
  const cancel = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (isImporting || holdPageRef.current) return;
    onCancel?.();
  });
  // On window so popups and the sign-in terminal, which handle Escape on document, go first.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Escape anywhere on the page, including with nothing focused
  useEffect(() => {
    if (!cancelable) return;
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [cancelable]);

  const folderPath = folder.trim();
  const folderName = folderPath ? splitOnboardingProjectPath(folderPath).name : "";
  const confirmed = folderPath.length > 0 && committedFolder.trim() === folderPath;
  const workspace =
    confirmed && folderError === null
      ? welcomeWorkspaceKey(environmentId, folderPath, projectImport.canWrite)
      : null;
  const control = welcomeFinish({
    agentReady,
    folder: folderPath,
    folderProblem: welcomeFolderProblem(folderPath, projectImport.canWrite),
    selectedCount: selected.length,
    newCount,
    importing: isImporting,
  });
  const actionLabel = isImporting
    ? {
        opening: gt`Opening…`,
        importing: gt`Importing…`,
        starting: gt`Starting…`,
      }[control.busy]
    : {
        open: gt`Open repository`,
        importNew: gt`${plural(
          { count: newCount },
          {
            one: part`Import ${{ count: newCount }} project and start`,
            other: part`Import ${{ count: newCount }} projects and start`,
          },
        )}`,
        importThreads: gt`Import threads and start`,
        start: gt({ context: "verb, finishes setup" })`Start`,
        openWithoutAgent: gt`Open without an agent`,
        startWithoutAgent: gt`Start without an agent`,
      }[control.label];
  const hint =
    control.blocked === "permission"
      ? gt`This connection cannot add projects. Clear the folder to continue without it.`
      : {
          folder: gt`Opens ${{ folder: folderName }} on ${{ computer: label }}. Nothing is sent until you press Send.`,
          import: gt`Imports the selected projects and their conversations on ${{ computer: label }}.`,
          scratch:
            control.missing === "agent"
              ? gt`You can connect an agent later in Settings.`
              : gt`Continue to your workspace on ${{ computer: label }}.`,
        }[control.lands];
  const mood = agentReady ? "ready" : agents.checking ? null : "hold";
  const canBrowse =
    isElectron && isPrimary && agents.serverConfig?.environment.platform.os === "windows";

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="s2-a01" data-stage2="A01">
            <header className="s2-a01-head">
              <div className="s2-a01-intro">
                <h1 tabIndex={-1} data-workspace-focus-default data-focus-key="welcome-heading">
                  {gt`Welcome to ${{ app: APP_BASE_NAME }}`}
                </h1>
                <p
                  className="s2-a01-profile"
                  data-tone={profile.kind === "checking" ? "busy" : "quiet"}
                >
                  {profile.kind === "checking" ? (
                    <>
                      <CircleDashedIcon aria-hidden="true" />
                      {gt`Checking ${{ computer: label }} for existing work…`}
                    </>
                  ) : profile.kind === "existing" ? (
                    <>
                      <HistoryIcon aria-hidden="true" />
                      {gt`${plural(
                        { count: profile.projectCount },
                        {
                          one: part`Existing work on ${{ computer: label }}: ${{ count: profile.projectCount }} project.`,
                          other: part`Existing work on ${{ computer: label }}: ${{ count: profile.projectCount }} projects.`,
                        },
                      )}`}
                    </>
                  ) : (
                    <T>
                      Setting up <Var>{label}</Var>
                    </T>
                  )}
                </p>
              </div>
              <div className="s2-a01-scene">
                <WelcomeArt surface="welcome" mood={mood} workspace={workspace} />
              </div>
            </header>
            <button
              type="button"
              className="s2-a01-skip"
              data-focus-key="welcome-skip"
              onClick={() => {
                hintRef.current?.focus();
                hintRef.current?.scrollIntoView({ block: "nearest" });
              }}
            >
              {gt`Skip to finish setup`}
            </button>
            <div className="s2-a01-sheet">
              <div className="s2-a01-rows">
                <div className="s2-a01-row" data-row="agent">
                  <WelcomeAgents
                    environmentId={environmentId}
                    label={label}
                    isPrimary={isPrimary}
                    keptFolder={folderName || null}
                    setupInstanceId={setupInstanceId}
                    onImportSourceEnabled={() => scan?.refresh()}
                  />
                </div>
                <div id={`projects:${environmentId}`} className="s2-a01-row" data-row="repository">
                  <WelcomeRepository
                    environmentId={environmentId}
                    label={label}
                    folder={folder}
                    confirmed={confirmed}
                    folderError={folderError}
                    canBrowse={canBrowse}
                    scan={scan}
                    onScan={() => setScanRequested(true)}
                    initiallyReviewing={reviewProjects}
                    projectImport={projectImport}
                    isImporting={isImporting}
                    onFolderChange={chooseFolder}
                    onFolderCommit={commitFolder}
                    onFolderError={setFolderError}
                  />
                </div>
                {agents.serverConfig && !reviewProjects ? (
                  <div className="s2-a01-row" data-row="features">
                    <div className="s2-a01-featurehead">
                      <h2 className="s2-a01-phonetitle">{gt`Choose your features`}</h2>
                      <p>{gt`Start simple and add more whenever you like in Settings → Features.`}</p>
                    </div>
                    <FeatureChecklist
                      environmentId={environmentId}
                      label={gt`Choose your features`}
                    />
                  </div>
                ) : null}
                {agents.serverConfig && showPairing ? (
                  <div className="s2-a01-row" data-row="phone">
                    <PairingSection key={environmentId} environmentId={environmentId} />
                  </div>
                ) : null}
              </div>

              <div className="s2-a01-finish">
                <div className="s2-a01-say">
                  <p
                    id={uid + "hint"}
                    ref={hintRef}
                    tabIndex={-1}
                    className="s2-a01-hint"
                    data-focus-key="welcome-finish-hint"
                    data-blocked={control.blocked ? "" : undefined}
                  >
                    {control.blocked ? <TriangleAlertIcon aria-hidden="true" /> : null}
                    <span>{hint}</span>
                  </p>
                </div>
                <div className="s2-a01-actions">
                  {onCancel === undefined ? null : (
                    <Button variant="ghost" size="lg" disabled={isImporting} onClick={onCancel}>
                      <T context="verb, leaves without importing">Back</T>
                    </Button>
                  )}
                  <Button
                    variant="you"
                    size="lg"
                    data-action="start.finish"
                    data-via={control.via}
                    data-focus-key="welcome-finish"
                    aria-describedby={uid + "hint"}
                    disabled={!control.enabled}
                    // The folder summary on blur would move this button between press and release.
                    onPointerDown={(event) => {
                      if (event.button === 0 && folderPath && !confirmed) event.preventDefault();
                    }}
                    onClick={start}
                  >
                    {actionLabel}
                  </Button>
                </div>
              </div>
            </div>
            <aside className="s2-a01-aside" aria-label={gt`About getting started`}>
              <BetaPrivacy />
              <div className="s2-a01-support">
                <Button
                  variant="ghost-muted"
                  size="sm"
                  data-focus-key="welcome-support"
                  render={<Link to="/settings/about" />}
                >
                  <LifeBuoyIcon />
                  {gt`Support and build information`}
                </Button>
                <p className="s2-a01-build">
                  {APP_BASE_NAME} {codeQomposerVersionName(APP_VERSION) ?? gt`development build`}
                </p>
              </div>
            </aside>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

const PrivatePairing = lazy(async () => ({
  default: (await import("../settings/ConnectionsSettings")).PrivatePairing,
}));

function PairingSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  // Keep the one-time credential in this page when the user folds the row and comes back.
  const [hasOpened, setHasOpened] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        if (next) setHasOpened(true);
        setOpen(next);
      }}
    >
      <div className="s2-a01-phonehead">
        <span className="s2-a01-phonemark" aria-hidden="true">
          <SmartphoneIcon />
        </span>
        <h2 className="s2-a01-phonetitle">
          <T>Pair a device over Tailscale (optional)</T>
        </h2>
        <CollapsibleTrigger
          render={<Button variant="ghost-muted" size="sm" data-focus-key="welcome-pairing" />}
        >
          {open ? gt`Hide pairing` : gt`Set up pairing`}
          <ChevronDownIcon aria-hidden className={cn("size-3.5", open && "rotate-180")} />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel animate={false} keepMounted={hasOpened}>
        <RenderErrorBoundary
          fallback={
            <p role="alert" className="text-sm text-muted-foreground">
              <T>Pairing couldn’t load. You can try again in Settings → Sharing and access.</T>
            </p>
          }
        >
          <Suspense fallback={<p role="status">{gt`Loading pairing options…`}</p>}>
            <PrivatePairing environmentId={environmentId} />
          </Suspense>
        </RenderErrorBoundary>
      </CollapsiblePanel>
    </Collapsible>
  );
}
