import type {
  AgentSessionProjectCandidate,
  EnvironmentId,
  ProjectId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  CommandId,
  ProviderDriverKind,
  withProviderUsageAccess,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  HistoryIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useLocale, useMessages, Var, plural, part } from "gt-react";
import { lazy, type ReactNode, Suspense, useEffect, useId, useRef, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { newProjectId, cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import {
  changeImportSelection,
  findAddedProjectId,
  groupOnboardingProjects,
  isNewOnboardingProject,
  nameImportFolders,
  onboardingProjectKey,
  type OnboardingProjectGroup,
  parseOnboardingProjectKey,
  partitionOnboardingProjects,
  rememberDefaultPicks,
  resolveImportPicks,
  resolveOnboardingLandingProject,
  resolveOnboardingProjectId,
  splitOnboardingProjectPath,
} from "../../onboarding/projectImport.logic";
import type { useProjectScans } from "../../onboarding/useProjectScans";
import type { WelcomeImportSelection } from "../../onboarding/welcomeState";
import { agentSessionImport, agentSessionRescan } from "../../state/agentSessions";
import { readProjects, useProjects, waitForProject } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { environmentProvidersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

const FolderPicker = lazy(async () => ({
  default: (await import("../ProjectFolderPicker")).ProjectFolderPicker,
}));

const SCAN_LIMIT_MESSAGE = msg(
  "Scan limit reached. Some projects or conversations may be missing.",
);

type ProjectScan = ReturnType<typeof useProjectScans>[number];
export type ProjectImport = ReturnType<typeof useProjectImport>;

export interface WelcomeImportOutcome {
  // An import ran, so this outcome replaces what an earlier visit reported.
  readonly imported: boolean;
  readonly warning: string;
  readonly importedThreadCount: number;
  // Picks that were not imported, for the next visit.
  readonly remainingSelection: WelcomeImportSelection | null;
}

/**
 * Welcome's Repository row: one folder to open, or earlier projects to import from agent history.
 * It only records choices; the page's single forward action opens or imports them.
 */
export function WelcomeRepository({
  environmentId,
  label,
  folder,
  confirmed,
  folderError,
  canBrowse,
  scan,
  onScan,
  initiallyReviewing,
  projectImport,
  isImporting,
  onFolderChange,
  onFolderCommit,
  onFolderError,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly folder: string;
  // The folder was committed (Enter, leaving the field, Browse) and can be tried.
  readonly confirmed: boolean;
  readonly folderError: string | null;
  // The desktop's own folder picker, on the computer it runs on.
  readonly canBrowse: boolean;
  readonly scan: ProjectScan | undefined;
  readonly onScan: () => void;
  // Opened from Settings to import, so the found projects are listed right away.
  readonly initiallyReviewing: boolean;
  readonly projectImport: ProjectImport;
  readonly isImporting: boolean;
  readonly onFolderChange: (value: string) => void;
  readonly onFolderCommit: (value: string) => void;
  readonly onFolderError: (error: string) => void;
}) {
  const gt = useGT();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const projects = useProjects();
  const importSources = useImportSources(environmentId);
  const { canWrite, selected, missingKeys } = projectImport;
  const path = folder.trim();
  const name = path ? splitOnboardingProjectPath(path).name : null;
  const ready = path.length > 0 && confirmed && folderError === null && canWrite;
  const known = ready && resolveOnboardingProjectId(projects, environmentId, { path }) !== null;
  const describedBy =
    [folderError ? id + "e" : null, canWrite ? null : id + "a"].filter(Boolean).join(" ") ||
    undefined;

  const clear = () => {
    onFolderChange("");
    inputRef.current?.focus();
  };
  const browse = async () => {
    try {
      const chosen = await readLocalApi()?.dialogs.pickFolder();
      if (chosen) {
        onFolderChange(chosen);
        onFolderCommit(chosen);
      }
    } catch {
      onFolderError(gt`The folder picker could not open. Enter the full path instead.`);
    }
  };

  const mode = path
    ? ready
      ? known
        ? gt`Open uses ${{ folder: name }}, already added on ${{ computer: label }}. No second project is made.`
        : gt`Open adds this one folder on ${{ computer: label }} as a project. Earlier conversations are not imported.`
      : null
    : !isImporting && selected.length === 0 && missingKeys.length === 0
      ? gt`No folder or history chosen. You can start without one and add a project later.`
      : null;

  return (
    <section
      className="s2-a03"
      data-stage2="A03"
      aria-labelledby={id + "h"}
      aria-busy={isImporting || undefined}
    >
      <header className="s2-a03-head">
        <span className="s2-a03-mark" aria-hidden="true">
          <FolderOpenIcon />
        </span>
        <h2 id={id + "h"}>{gt`Projects`}</h2>
        <span className="s2-a03-badge">
          {folderError ? (
            <span className="s2-a03-chip" data-tone="failed">
              <CircleAlertIcon aria-hidden="true" />
              {gt`Needs a fix`}
            </span>
          ) : ready ? (
            <span className="s2-a03-chip" data-tone="confirmed">
              <CheckIcon aria-hidden="true" />
              {name} · {label}
            </span>
          ) : (
            <span className="s2-a03-sub">{gt`Optional`}</span>
          )}
        </span>
      </header>

      <div className="s2-a03-field">
        <label htmlFor={id + "p"}>{gt`Repository folder`}</label>
        <div className="s2-a03-pathrow">
          <span className="s2-a03-input">
            <Input
              id={id + "p"}
              ref={inputRef}
              font="mono"
              value={folder}
              placeholder={gt`Full folder path`}
              disabled={isImporting}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-invalid={folderError ? true : undefined}
              aria-describedby={describedBy}
              data-action="start.folder"
              onChange={(event) => onFolderChange(event.target.value)}
              onBlur={() => onFolderCommit(folder)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onFolderCommit(folder);
                }
              }}
            />
          </span>
          {folder ? (
            <Button
              variant="ghost-muted"
              disabled={isImporting}
              aria-describedby={id + "k"}
              // Keeps the field from committing a folder that this click removes.
              onPointerDown={(event) => event.preventDefault()}
              onClick={clear}
            >
              <XIcon />
              {gt`Clear`}
            </Button>
          ) : null}
          <Button
            variant="outline"
            disabled={isImporting || !canWrite}
            onClick={() => (canBrowse ? void browse() : setBrowsing(true))}
          >
            <FolderSearchIcon />
            {gt`Browse folders`}
          </Button>
          {browsing && (
            <Dialog open onOpenChange={setBrowsing}>
              <DialogPopup className="sm:max-w-3xl">
                <DialogHeader>
                  <DialogTitle>{gt`Repository folder`}</DialogTitle>
                </DialogHeader>
                <DialogPanel>
                  <Suspense fallback={<p role="status">{gt`Loading…`}</p>}>
                    <FolderPicker
                      mode="choose"
                      initialEnvironmentId={environmentId}
                      onChoose={(choice) => {
                        if (choice.environmentId !== environmentId) return;
                        onFolderChange(choice.path);
                        onFolderCommit(choice.path);
                        setBrowsing(false);
                      }}
                    />
                  </Suspense>
                </DialogPanel>
              </DialogPopup>
            </Dialog>
          )}
        </div>
        <span id={id + "k"} className="sr-only">
          {gt`Clears only the folder. Your agent choice stays.`}
        </span>
        <p className="s2-a03-sub">
          {gt`Open an existing folder to start a conversation. Opening it sends no model request.`}
        </p>
        {folderError ? (
          <p id={id + "e"} role="alert" className="s2-a03-msg" data-tone="failed">
            <CircleAlertIcon aria-hidden="true" />
            <span>{folderError}</span>
          </p>
        ) : null}
        {canWrite ? null : (
          <p id={id + "a"} role="status" className="s2-a03-msg" data-tone="waiting">
            <TriangleAlertIcon aria-hidden="true" />
            <span>
              {gt`This connection cannot add projects.`} {gt`You can still start without one.`}
            </span>
          </p>
        )}
      </div>

      {scan || importSources.count > 0 ? (
        <div className="s2-a03-work" role="group" aria-labelledby={id + "w"}>
          <div className="s2-a03-workhead">
            <HistoryIcon aria-hidden="true" />
            <h3 id={id + "w"}>{gt`Import from history`}</h3>
            {importSources.count > 0 ? (
              <span className="s2-a03-sub">
                <T>
                  From your <Var>{importSources.label}</Var> history
                </T>
              </span>
            ) : null}
          </div>
          {path ? (
            <p className="s2-a03-sub" data-part="history-paused">
              {gt`History import is off while a folder is chosen.`}{" "}
              {selected.length > 0 ? gt`Your picks are kept.` + " " : null}
              {gt`Clear the folder to import instead.`}
            </p>
          ) : !canWrite ? (
            <p className="s2-a03-sub" role="status">
              <T>This connection cannot import projects or thread history.</T>
            </p>
          ) : scan ? (
            <>
              <EarlierWork
                environmentId={environmentId}
                scan={scan}
                projectImport={projectImport}
                isImporting={isImporting}
                initiallyReviewing={initiallyReviewing}
              />
              <MissingFolders scan={scan} projectImport={projectImport} isImporting={isImporting} />
            </>
          ) : (
            <ScanHistory environmentId={environmentId} disabled={isImporting} onScan={onScan} />
          )}
        </div>
      ) : null}

      {mode ? (
        <p className="s2-a03-mode" data-part="mode">
          {mode}
        </p>
      ) : null}
    </section>
  );
}

/** Asks before reading agent history. The same press can also allow usage stats. */
function ScanHistory({
  environmentId,
  disabled,
  onScan,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onScan: () => void;
}) {
  const gt = useGT();
  const providers = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [includeUsage, setIncludeUsage] = useState(false);
  const instances = canManageProviders ? serverConfig?.settings.providerInstances : undefined;
  const unanswered = instances
    ? (providers ?? []).filter(
        (provider) =>
          provider.enabled &&
          isImportSource(provider.driver) &&
          instances[provider.instanceId]?.usageAccess === undefined,
      )
    : [];
  const start = async () => {
    onScan();
    if (!includeUsage || !instances) return;
    const results = await Promise.all(
      unanswered.map((provider) =>
        persistProviderInstance({
          operation: "upsert",
          instanceId: provider.instanceId,
          instance: withProviderUsageAccess(
            instances[provider.instanceId],
            provider.driver,
            "allowed",
          ),
        }),
      ),
    );
    // The scan goes ahead either way; Usage asks again for any agent that did not save.
    if (results.some((result) => result._tag === "Failure" && !isAtomCommandInterrupted(result))) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  };
  return (
    <>
      <p className="s2-a03-sub">
        <T>
          A scan reads your session history to find the folders you worked in, and their git
          remotes.
        </T>
      </p>
      {unanswered.length > 0 ? (
        <label className="s2-a03-pick">
          <Checkbox
            checked={includeUsage}
            disabled={disabled}
            data-action="start.usageAccess"
            onCheckedChange={(checked) => setIncludeUsage(checked === true)}
          />
          <span className="s2-a03-sub">
            <T>
              Also show my usage stats from these agents, which can read their sign-in to check
              limits
            </T>
          </span>
        </label>
      ) : null}
      <div>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void start()}>
          <T>Scan history</T>
        </Button>
      </div>
    </>
  );
}

function EarlierWork({
  environmentId,
  scan,
  projectImport,
  isImporting,
  initiallyReviewing,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: ProjectScan;
  readonly projectImport: ProjectImport;
  readonly isImporting: boolean;
  readonly initiallyReviewing: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { label: importSourcesLabel } = useImportSources(environmentId);
  const [reviewing, setReviewing] = useState(initiallyReviewing);
  const { canWrite, candidates, isNew, recent, selected, selectedKeys, setSelectedKeys } =
    projectImport;
  if (scan.isPending && candidates.length === 0) {
    return (
      <p className="s2-a03-sub">
        <T>
          Looking for projects in your <Var>{importSourcesLabel}</Var> history…
        </T>
      </p>
    );
  }
  const retry = (
    <Button variant="ghost" size="sm" onClick={scan.refresh}>
      <T>Retry</T>
    </Button>
  );
  if (scan.error !== null && candidates.length === 0) {
    return (
      <div role="alert" className="s2-a03-msg" data-tone="failed" data-part="scan-failed">
        <CircleAlertIcon aria-hidden="true" />
        <span>{gt`Could not check projects. ${{ error: scan.error }}`}</span>
        {retry}
      </div>
    );
  }
  if (candidates.length === 0) {
    return (
      <p className="s2-a03-sub" role="status" data-part="scan-empty">
        {scan.data?.truncated
          ? m(SCAN_LIMIT_MESSAGE)
          : gt`No earlier projects found in agent history.`}
      </p>
    );
  }

  const allKeys = candidates.map((candidate) => candidate.key);
  // Checking the box picks recent new projects, else any new ones, else everything listed.
  const fresh = candidates.filter(isNew);
  const defaultKeys = (recent.length > 0 ? recent : fresh.length > 0 ? fresh : candidates).map(
    (candidate) => candidate.key,
  );
  const partial =
    selected.length > 0 &&
    selected.length < candidates.length &&
    !(selected.length === defaultKeys.length && defaultKeys.every((key) => selectedKeys.has(key)));
  return (
    <>
      <div className="s2-a03-all">
        <label className="s2-a03-pick">
          <Checkbox
            checked={canWrite && selected.length > 0}
            indeterminate={canWrite && partial}
            disabled={isImporting || !canWrite}
            data-action="start.pickHistory"
            onCheckedChange={(checked) =>
              setSelectedKeys(
                new Set(checked ? defaultKeys : []),
                checked ? {} : { optedOut: true, missing: [] },
              )
            }
          />
          <span className="s2-a03-picktext">
            <strong>
              {canWrite && selected.length > 0
                ? gt`${plural(
                    { count: selected.length },
                    {
                      one: part`Import ${{ count: selected.length }} project and its threads`,
                      other: part`Import ${{ count: selected.length }} projects and their threads`,
                    },
                  )}`
                : gt`Import projects and their threads`}
            </strong>
            <span className="s2-a03-sub">
              {gt`${plural(
                { selected: canWrite ? selected.length : 0 },
                {
                  one: part`${{ selected: canWrite ? selected.length : 0 }} of ${{ total: candidates.length }} selected`,
                  other: part`${{ selected: canWrite ? selected.length : 0 }} of ${{ total: candidates.length }} selected`,
                },
              )}`}
            </span>
          </span>
        </label>
        {canWrite ? (
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={reviewing}
            onClick={() => setReviewing((open) => !open)}
          >
            {reviewing
              ? gt`Hide`
              : gt`${plural(
                  { count: candidates.length },
                  {
                    one: part`Review all ${{ count: candidates.length }}`,
                    other: part`Review all ${{ count: candidates.length }}`,
                  },
                )}`}
            <ChevronDownIcon className={cn("size-3.5", reviewing && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      {reviewing && canWrite ? (
        <fieldset className="s2-a03-review" disabled={isImporting}>
          <legend className="sr-only">{gt`Import projects and their threads`}</legend>
          <div className="s2-a03-tools">
            <span className="s2-a03-sub" role="status">
              {gt`${plural(
                { selected: selected.length },
                {
                  one: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                  other: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                },
              )}`}
            </span>
            <Button
              variant="ghost"
              size="xs"
              disabled={selected.length === candidates.length}
              onClick={() => setSelectedKeys(new Set(allKeys))}
            >
              <T>Select all</T>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={selected.length === 0}
              onClick={() => setSelectedKeys(new Set(), { missing: [] })}
            >
              <T>Select none</T>
            </Button>
          </div>
          <ScrollArea scrollFade chainVerticalScroll className="h-auto max-h-80">
            <div className="space-y-0.5 pr-3">
              <ImportCandidateList
                candidates={candidates}
                selectedKeys={selectedKeys}
                onSelectionChange={setSelectedKeys}
              />
            </div>
          </ScrollArea>
        </fieldset>
      ) : null}
      {scan.data?.truncated ? (
        <p className="s2-a03-sub" role="status">
          {m(SCAN_LIMIT_MESSAGE)}
        </p>
      ) : null}
      {scan.error !== null ? (
        <div role="alert" className="s2-a03-msg" data-tone="waiting" data-part="scan-partial">
          <TriangleAlertIcon aria-hidden="true" />
          <span>{gt`Could not check projects again. ${{ error: scan.error }}`}</span>
          {retry}
        </div>
      ) : null}
    </>
  );
}

/** Picks the latest scan does not list. Each stays the user's choice until it is unchecked. */
function MissingFolders({
  scan,
  projectImport,
  isImporting,
}: {
  readonly scan: ProjectScan;
  readonly projectImport: ProjectImport;
  readonly isImporting: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const { missingKeys, isListed, selectedKeys, setSelectedKeys } = projectImport;
  // Unchecked rows stay while the page is open, so the choice can be reversed in place.
  const [unchecked, setUnchecked] = useState<ReadonlyArray<string>>([]);
  const rows = [...new Set([...missingKeys, ...unchecked])]
    .filter((key) => !isListed(key))
    .toSorted();
  return (
    <>
      <div role="status" className="contents">
        {missingKeys.length > 0 ? (
          <p id={id} className="s2-a03-msg" data-tone="waiting" data-part="missing-folders">
            <TriangleAlertIcon aria-hidden="true" />
            <span>
              {gt`${plural(
                { count: missingKeys.length },
                {
                  one: "A selected folder is no longer available and will not be imported. Restore it and scan again, or uncheck it.",
                  other: part`${{ count: missingKeys.length }} selected folders are no longer available and will not be imported. Restore them and scan again, or uncheck them.`,
                },
              )}`}
            </span>
          </p>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <fieldset className="s2-a03-review" disabled={isImporting}>
          <legend className="sr-only">{gt`Folders no longer available`}</legend>
          {rows.map((key) => {
            const checked = missingKeys.includes(key);
            const path = parseOnboardingProjectKey(key)?.path ?? key;
            return (
              <ImportFolderLabel key={key}>
                <Checkbox
                  checked={checked}
                  aria-label={path}
                  aria-describedby={checked ? id : undefined}
                  onCheckedChange={(next) => {
                    const others = missingKeys.filter((missing) => missing !== key);
                    if (next !== true) setUnchecked([...unchecked, key]);
                    setSelectedKeys(selectedKeys, {
                      missing: next === true ? [...others, key] : others,
                    });
                  }}
                />
                <ProjectPathText path={path} className="flex-1 text-xs" />
              </ImportFolderLabel>
            );
          })}
          <div className="s2-a03-tools">
            <Button variant="ghost" size="xs" onClick={scan.refresh}>
              <RefreshIcon refreshing={scan.isPending} />
              {gt`Scan again`}
            </Button>
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

// Creates the selected projects, then imports each one's agent history. Owns retry state so a
// second Start resumes instead of recreating projects.
export function useProjectImport({
  scan,
  canWrite,
  importSelection,
  onImportSelectionChange,
  onFolderError,
  isImporting,
  setIsImporting,
  holdPageRef,
  onDone,
}: {
  readonly scan: ProjectScan | undefined;
  readonly canWrite: boolean;
  readonly importSelection: WelcomeImportSelection | null;
  readonly onFolderError: (error: string) => void;
  readonly onImportSelectionChange: (next: WelcomeImportSelection) => void;
  readonly isImporting: boolean;
  readonly setIsImporting: (value: boolean) => void;
  // Blocks leaving the page; onDone releases it before landing.
  readonly holdPageRef: { current: boolean };
  readonly onDone: (
    projectRef: ScopedProjectRef | undefined,
    outcome: WelcomeImportOutcome,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });
  const rescanProjects = useAtomCommand(agentSessionRescan, { reportFailure: false });
  // Per project, so a retry that skips finished projects still counts their threads.
  const importedThreadsRef = useRef(new Map<string, number>());
  const importedProjectsRef = useRef(new Map<string, ScopedProjectRef>());
  const projectsWithImportedHistoryRef = useRef(new Map<string, ScopedProjectRef>());
  const lastImportSelectionRef = useRef<ReadonlyArray<string>>([]);
  const projectAttemptsRef = useRef(
    new Map<string, { readonly projectId: ProjectId; readonly commandId: CommandId }>(),
  );
  const importGenerationRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bumps the import generation on mount and unmount so in-flight imports drop stale results
  useEffect(() => {
    importGenerationRef.current += 1;
    return () => {
      importGenerationRef.current += 1;
    };
  }, []);

  const { available: candidates, recent: recentActive } = partitionOnboardingProjects(
    scan?.data?.candidates.map((candidate) => ({
      ...candidate,
      environmentId: scan.environmentId,
      key: onboardingProjectKey(scan.environmentId, candidate.path),
    })) ?? [],
  );
  // Projects already in codeQomposer stay in the list, but reopening the page does not import their
  // history again unless the user picks them. The scan can be 30 s old, so the live list decides.
  const projects = useProjects();
  const isNewProject = isNewOnboardingProject(projects);
  const isNew = (candidate: ImportCandidate) => isNewProject(candidate.environmentId, candidate);
  const recent = recentActive.filter(isNew);
  const recentKeys = new Set(recent.map((candidate) => candidate.key));
  const listedKeys = new Set(candidates.map((candidate) => candidate.key));
  const [rememberedDefaults, setRememberedDefaults] = useState<ReadonlySet<string>>(new Set());
  // Without a scan answer nothing can be missing yet.
  const scanned = scan?.data != null;
  const defaultKeys = scanned
    ? rememberDefaultPicks(rememberedDefaults, listedKeys, recentKeys)
    : rememberedDefaults;
  if (defaultKeys !== rememberedDefaults) setRememberedDefaults(defaultKeys);
  const picks = resolveImportPicks({
    environmentId: scan?.environmentId,
    listedKeys,
    defaultKeys,
    selection: importSelection,
  });
  const selected = candidates.filter((candidate) => picks.selectedKeys.has(candidate.key));
  const { selectedKeys } = picks;
  const missingKeys = scanned ? picks.missingKeys : [];
  const setSelectedKeys = (
    keys: ReadonlySet<string>,
    { optedOut = false, missing = missingKeys } = {},
  ) =>
    onImportSelectionChange(
      changeImportSelection(
        importSelection,
        [...listedKeys, ...missingKeys],
        [...keys, ...missing],
        optedOut,
      ),
    );
  const nameFolders = (paths: ReadonlyArray<string>) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(nameImportFolders(paths));

  const importedThreadTotal = () =>
    lastImportSelectionRef.current.reduce(
      (total, key) => total + (importedThreadsRef.current.get(key) ?? 0),
      0,
    );

  const finishAfterImport = ({
    imported = false,
    warnings = [],
    unfinished = [],
    missing = missingKeys,
  }: {
    readonly imported?: boolean;
    readonly warnings?: ReadonlyArray<string>;
    readonly unfinished?: ReadonlyArray<string>;
    readonly missing?: ReadonlyArray<string>;
  } = {}) => {
    const remaining = [...unfinished, ...missing];
    const warning = [
      ...warnings,
      ...(missing.length > 0
        ? [
            gt`${plural(
              { count: missing.length },
              {
                one: part`${{
                  folders: nameFolders(
                    missing.map((key) => parseOnboardingProjectKey(key)?.path ?? key),
                  ),
                }} is no longer available, so it was not imported.`,
                other: part`${{
                  folders: nameFolders(
                    missing.map((key) => parseOnboardingProjectKey(key)?.path ?? key),
                  ),
                }} are no longer available, so they were not imported.`,
              },
            )}`,
          ]
        : []),
      ...(remaining.length > 0
        ? [gt`Your choice is kept. To try again, open Welcome from Settings → About.`]
        : []),
    ].join(" ");
    const remainingSelection =
      remaining.length > 0
        ? changeImportSelection(importSelection, [...listedKeys, ...missingKeys], remaining)
        : null;
    const complete = (projectRef: ScopedProjectRef | undefined) =>
      onDone(projectRef, {
        imported,
        warning,
        importedThreadCount: importedThreadTotal(),
        remainingSelection,
      });
    const projectRef = resolveOnboardingLandingProject(
      lastImportSelectionRef.current,
      projectsWithImportedHistoryRef.current,
      importedProjectsRef.current,
    );
    // Busy until setup is saved, so Start cannot run the import again meanwhile.
    setIsImporting(true);
    if (projectRef === undefined) {
      void complete(undefined).then((completed) => {
        if (!completed) setIsImporting(false);
      });
      return;
    }
    holdPageRef.current = true;
    const importGeneration = importGenerationRef.current;
    // waitForProject gives up after its timeout, so a project that never reaches the client
    // still finishes setup, just without landing in it.
    void waitForProject(projectRef)
      .then(
        () => projectRef,
        () => undefined,
      )
      .then(async (landing) => {
        if (importGeneration !== importGenerationRef.current) {
          holdPageRef.current = false;
          return;
        }
        const completed = await complete(landing);
        if (!completed) setIsImporting(false);
      });
  };

  const runImport = async (selection: typeof candidates, importHistory = true) => {
    if (isImporting) return;
    const hasAccess = () =>
      selection.every((candidate) =>
        readEnvironmentScope(candidate.environmentId, AuthOrchestrationOperateScope),
      );
    // The permission message shows from the session's scopes.
    const stopForDeniedAccess = () => setIsImporting(false);
    if (!hasAccess()) {
      stopForDeniedAccess();
      return;
    }
    setIsImporting(true);
    lastImportSelectionRef.current = selection.map((candidate) => candidate.key);
    const importGeneration = importGenerationRef.current;
    const importedThreads = importedThreadsRef.current;
    const importedProjects = importedProjectsRef.current;
    const projectAttempts = projectAttemptsRef.current;
    let skippedThreadCount = 0;
    const partlyImported = new Set<string>();
    const refreshEnvironments = new Set<EnvironmentId>();
    const rescans = new Map<EnvironmentId, ReturnType<typeof rescanProjects>>();
    // The host refuses a folder it already has, which this client's list may not show yet.
    const findAdded = async ({ environmentId, path }: ImportCandidate) => {
      const listed = findAddedProjectId(readProjects(), environmentId, path, []);
      if (listed !== null || !importHistory) return listed;
      const rescan = rescans.get(environmentId) ?? rescanProjects({ environmentId, input: {} });
      rescans.set(environmentId, rescan);
      const result = await rescan;
      if (result._tag !== "Success") return null;
      const { candidates: rescanned, scannedAt } = result.value;
      return findAddedProjectId(
        readProjects(),
        environmentId,
        path,
        rescanned.map((candidate) => ({ ...candidate, scannedAt })),
      );
    };
    // Resolves false when the run stopped early: a newer run, an unmount, or lost access.
    const importEach = async () => {
      for (const candidate of selection) {
        const { environmentId } = candidate;
        if (importGeneration !== importGenerationRef.current) return false;
        if (!hasAccess()) {
          stopForDeniedAccess();
          return false;
        }
        if (importedProjects.has(candidate.key)) continue;
        let projectId = resolveOnboardingProjectId(readProjects(), environmentId, candidate);
        if (projectId === null) {
          let attempt = projectAttempts.get(candidate.key);
          if (attempt === undefined) {
            const nextProjectId = newProjectId();
            attempt = {
              projectId: nextProjectId,
              commandId: CommandId.make(`onboarding:project:create:${nextProjectId}`),
            };
            projectAttempts.set(candidate.key, attempt);
          }
          projectId = attempt.projectId;
          const result = await createProject({
            environmentId,
            input: {
              projectId,
              commandId: attempt.commandId,
              title: candidate.title,
              workspaceRoot: candidate.path,
              createWorkspaceRootIfMissing: false,
              defaultModelSelection: null,
            },
          });
          if (importGeneration !== importGenerationRef.current) return false;
          if (result._tag !== "Success") {
            const interrupted = isAtomCommandInterrupted(result);
            if (!interrupted) projectAttempts.delete(candidate.key);
            const added = interrupted ? null : await findAdded(candidate);
            if (importGeneration !== importGenerationRef.current) return false;
            if (added !== null) {
              projectId = added;
            } else if (!importHistory) {
              onFolderError(
                gt`Could not open this folder. Check its path and the server’s access, then try again.`,
              );
              holdPageRef.current = false;
              setIsImporting(false);
              return false;
            } else {
              if (!interrupted) refreshEnvironments.add(environmentId);
              continue;
            }
          }
        }

        if (!hasAccess()) {
          stopForDeniedAccess();
          return false;
        }
        if (!importHistory) {
          importedProjects.set(candidate.key, scopeProjectRef(environmentId, projectId));
          continue;
        }
        const threadImportResult = await importThreads({
          environmentId,
          input: { projectId, expectedWorkspaceRoot: candidate.path },
        });
        if (importGeneration !== importGenerationRef.current) return false;
        if (threadImportResult._tag === "Success") {
          importedThreads.set(
            candidate.key,
            (importedThreads.get(candidate.key) ?? 0) + threadImportResult.value.importedCount,
          );
          skippedThreadCount += threadImportResult.value.skippedCount;
          if (threadImportResult.value.importedCount > 0) {
            projectsWithImportedHistoryRef.current.set(
              candidate.key,
              scopeProjectRef(environmentId, projectId),
            );
          }
          if (threadImportResult.value.skippedCount > 0) {
            partlyImported.add(candidate.key);
          } else {
            importedProjects.set(candidate.key, scopeProjectRef(environmentId, projectId));
          }
        } else if (!isAtomCommandInterrupted(threadImportResult)) {
          projectAttempts.delete(candidate.key);
          refreshEnvironments.add(environmentId);
        }
      }
      return true;
    };
    holdPageRef.current = true;
    const completed = await importEach().finally(() => {
      holdPageRef.current = false;
    });
    if (!completed) return;
    if (scan && refreshEnvironments.has(scan.environmentId)) scan.refresh();
    setIsImporting(false);
    const incomplete = selection.filter((candidate) => !importedProjects.has(candidate.key));
    const partly = incomplete.filter((candidate) => partlyImported.has(candidate.key));
    const unfinished = incomplete.filter((candidate) => !partlyImported.has(candidate.key));
    const missing = importHistory ? missingKeys : [];
    const importedThreadCount = importedThreadTotal();
    const warnings: Array<string> = [];
    if (importedThreadCount > 0 && incomplete.length + missing.length > 0) {
      warnings.push(
        gt`${plural(
          { count: importedThreadCount },
          {
            one: part`Imported ${{ count: importedThreadCount }} thread.`,
            other: part`Imported ${{ count: importedThreadCount }} threads.`,
          },
        )}`,
      );
    }
    if (partly.length > 0) {
      warnings.push(
        gt`${plural(
          { count: skippedThreadCount },
          {
            one: part`${{ count: skippedThreadCount }} thread from ${{ projects: nameFolders(partly.map((candidate) => candidate.path)) }} could not be imported.`,
            other: part`${{ count: skippedThreadCount }} threads from ${{ projects: nameFolders(partly.map((candidate) => candidate.path)) }} could not be imported.`,
          },
        )}`,
      );
    }
    if (unfinished.length > 0) {
      warnings.push(
        gt`History from ${{ projects: nameFolders(unfinished.map((candidate) => candidate.path)) }} could not be imported.`,
      );
    }
    finishAfterImport({
      imported: importHistory,
      warnings,
      unfinished: unfinished.map((candidate) => candidate.key),
      missing,
    });
  };

  return {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    missingKeys,
    isListed: (key: string) => listedKeys.has(key),
    setSelectedKeys,
    runImport,
    finishAfterImport,
  };
}

export type ImportCandidate = AgentSessionProjectCandidate & {
  readonly environmentId: EnvironmentId;
  readonly key: string;
};

function ImportCandidateList({
  candidates,
  selectedKeys,
  onSelectionChange,
}: {
  readonly candidates: ReadonlyArray<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onSelectionChange: (next: ReadonlySet<string>) => void;
}) {
  const otherLabelId = useId();
  const { repositories, other } = groupOnboardingProjects(candidates);
  const setKeys = (keys: ReadonlyArray<string>, checked: boolean) => {
    const next = new Set(selectedKeys);
    for (const key of keys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    onSelectionChange(next);
  };
  const otherSelected = other.filter((candidate) => selectedKeys.has(candidate.key)).length;
  const gt = useGT();

  return (
    <>
      {repositories.map((group) => (
        <ImportRepositoryGroup
          key={group.key}
          group={group}
          selectedKeys={selectedKeys}
          onToggle={setKeys}
        />
      ))}
      {other.length > 0 ? (
        <Collapsible>
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
            <Checkbox
              aria-labelledby={otherLabelId}
              checked={otherSelected === other.length}
              indeterminate={otherSelected > 0 && otherSelected < other.length}
              onCheckedChange={(checked) =>
                setKeys(
                  other.map((candidate) => candidate.key),
                  checked === true,
                )
              }
            />
            <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
              <span id={otherLabelId} className="truncate text-sm text-muted-foreground">
                <T>Other folders</T>
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {gt`${plural(
                  { count: other.length },
                  {
                    one: part`${{ count: other.length }} folder`,
                    other: part`${{ count: other.length }} folders`,
                  },
                )}`}
              </span>
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            {other.map((candidate) => (
              <ImportCandidateRow
                key={candidate.key}
                candidate={candidate}
                path={candidate.path}
                nested
                checked={selectedKeys.has(candidate.key)}
                onCheckedChange={(checked) => setKeys([candidate.key], checked)}
              />
            ))}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </>
  );
}

function ImportRepositoryGroup({
  group,
  selectedKeys,
  onToggle,
}: {
  readonly group: OnboardingProjectGroup<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onToggle: (keys: ReadonlyArray<string>, checked: boolean) => void;
}) {
  const keys = group.candidates.map((candidate) => candidate.key);
  const selectedCount = keys.filter((key) => selectedKeys.has(key)).length;
  const single = group.candidates.length === 1;
  const only = group.candidates[0];
  if (single && only !== undefined) {
    return (
      <ImportCandidateRow
        candidate={only}
        label={group.label}
        path={only.path}
        checked={selectedKeys.has(only.key)}
        onCheckedChange={(checked) => onToggle([only.key], checked)}
      />
    );
  }
  return (
    <Collapsible defaultOpen>
      <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
        <Checkbox
          aria-label={group.label}
          checked={selectedCount === keys.length}
          indeterminate={selectedCount > 0 && selectedCount < keys.length}
          onCheckedChange={(checked) => onToggle(keys, checked === true)}
        />
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
          <span className="truncate text-sm font-medium">{group.label}</span>
          <ImportRowMeta
            sources={[...new Set(group.candidates.flatMap((c) => c.sources))]}
            threadCount={group.threadCount}
            lastActiveAt={group.lastActiveAt}
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        {group.candidates.map((candidate) => (
          <ImportCandidateRow
            key={candidate.key}
            candidate={candidate}
            path={candidate.path}
            nested
            checked={selectedKeys.has(candidate.key)}
            onCheckedChange={(checked) => onToggle([candidate.key], checked)}
          />
        ))}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ProjectPathText({
  path,
  className,
}: {
  readonly path: string;
  readonly className?: string;
}) {
  const { name, parent } = splitOnboardingProjectPath(path);
  return (
    <span className={cn("flex min-w-0 items-baseline font-mono", className)}>
      {parent.length > 0 ? <span className="truncate">{parent}</span> : null}
      <span className="max-w-full shrink-0 truncate">{name}</span>
    </span>
  );
}

function ImportFolderLabel({
  nested = false,
  children,
}: {
  readonly nested?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40 has-disabled:cursor-default",
        nested && "pl-8",
      )}
    >
      {children}
    </label>
  );
}

function ImportCandidateRow({
  candidate,
  label,
  path,
  nested = false,
  checked,
  onCheckedChange,
}: {
  readonly candidate: ImportCandidate;
  readonly label?: string;
  readonly path?: string;
  readonly nested?: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <ImportFolderLabel nested={nested}>
      <Checkbox checked={checked} onCheckedChange={(value) => onCheckedChange(value === true)} />
      <SharedTooltipTrigger
        render={<span className="flex min-w-0 flex-1 items-baseline gap-2 truncate" />}
        label={candidate.path}
        variant="code"
      >
        {label !== undefined ? <span className="truncate text-sm font-medium">{label}</span> : null}
        {path !== undefined ? (
          <ProjectPathText
            path={path}
            className={label === undefined ? "text-xs" : "text-2xs text-muted-foreground"}
          />
        ) : null}
      </SharedTooltipTrigger>
      <ImportRowMeta
        sources={nested ? null : candidate.sources}
        threadCount={candidate.threadCount}
        lastActiveAt={candidate.lastActiveAt}
      />
    </ImportFolderLabel>
  );
}

const IMPORT_SOURCE_NAMES: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  pi: "Pi",
};
const isImportSource = Schema.is(AgentSessionSource);

// The scan reads only agents that are turned on, so name only those.
function useImportSources(environmentId: EnvironmentId) {
  const providers = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const sources = AgentSessionSource.literals.filter((source) =>
    providers?.some((provider) => provider.enabled && provider.driver === source),
  );
  return {
    count: sources.length,
    label: new Intl.ListFormat(useLocale(), { type: "conjunction" }).format(
      sources.map((source) => IMPORT_SOURCE_NAMES[source]),
    ),
  };
}

function ImportRowMeta({
  sources,
  threadCount,
  lastActiveAt,
}: {
  readonly sources: ReadonlyArray<AgentSessionSource> | null;
  readonly threadCount: number;
  readonly lastActiveAt: string | null;
}) {
  const messages = useMessages();
  const age = lastActiveAt === null ? "" : formatCompactRelativeTime(lastActiveAt, messages);
  return (
    <span className="ml-auto grid shrink-0 grid-cols-[1rem_1rem_1rem_2.5rem_2.25rem] items-center gap-x-1 text-xs text-muted-foreground tabular-nums">
      {AgentSessionSource.literals.map((source) => (
        <span key={source} className="flex size-4 items-center justify-center">
          {sources?.includes(source) ? (
            <span role="img" aria-label={IMPORT_SOURCE_NAMES[source]}>
              <ProviderInstanceIcon
                driverKind={ProviderDriverKind.make(source)}
                displayName={IMPORT_SOURCE_NAMES[source]}
                iconClassName="size-3"
              />
            </span>
          ) : null}
        </span>
      ))}
      <span className="text-right">{threadCount}</span>
      <span className="text-right whitespace-nowrap">{age}</span>
    </span>
  );
}
