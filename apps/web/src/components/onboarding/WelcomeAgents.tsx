import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  isManagedDriverAllowed,
  isProviderAvailable,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import {
  BanIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleOffIcon,
  CircleXIcon,
  DownloadIcon,
  InfoIcon,
  PlusIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import {
  WELCOME_AGENT_TONE,
  welcomeAgentStatus,
  type WelcomeAgentStatus,
} from "../../onboarding/providerReadiness.logic";
import {
  codexCardProvider,
  codexNeedsSetup,
  groupWelcomeAgents,
  isBrokenVersion,
  isFirstClassAgentDriver,
  welcomeAgentState,
} from "../../onboarding/welcomePage.logic";
import { providerSetupGuide, withHostSupport } from "../../onboarding/providerSetupGuide";
import {
  joinsSetUpAll,
  openSetupAgent,
  setUpInstance,
  welcomeSetupStep,
  type WelcomeSetupStep,
} from "../../onboarding/welcomeSetup.logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentProvidersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ACPRegistryIcon } from "../Icons";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";
import AgentSetupTerminal from "../settings/AgentSetupTerminal";
import {
  createAgentTerminalSession,
  INSTALLABLE_DRIVERS,
  isInstallableDriver,
  type AgentTerminalServerConfig,
  type AgentTerminalSession,
} from "../settings/agentTerminalSession";
import { useDesktopCliCommand } from "../settings/CliCommandSettingsRow";
import { CodexSetupSection } from "../settings/CodexSetupSection";
import { readCodexSetupMode } from "../settings/CodexSetupSection.logic";
import { getProviderSummary, providerAuthLabel } from "../settings/providerStatus";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { toastManager } from "../ui/toast";
import { AgentSetupSteps, QueuedAgentNote, useWelcomeSetup } from "./WelcomeAgentSetup";

/** Only the config this page reads, so a provider check elsewhere does not redraw it. */
const welcomeServerConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): AgentTerminalServerConfig | null => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config === null) return null;
    const previous = Option.getOrNull(get.self<AgentTerminalServerConfig | null>());
    if (
      previous !== null &&
      previous.cwd === config.cwd &&
      previous.environment === config.environment &&
      previous.keybindings === config.keybindings &&
      previous.managedPolicy === config.managedPolicy &&
      previous.settings === config.settings
    ) {
      return previous;
    }
    return {
      cwd: config.cwd,
      environment: config.environment,
      keybindings: config.keybindings,
      settings: config.settings,
      ...(config.managedPolicy !== undefined ? { managedPolicy: config.managedPolicy } : {}),
    };
  }).pipe(Atom.withLabel(`web-welcome-server-config:${environmentId}`)),
);

/** Shared by the page (to choose its forward action) and this section, so both agree on what is ready. */
export function useWelcomeAgents(environmentId: EnvironmentId) {
  const m = useMessages();
  const reported = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(welcomeServerConfigAtom(environmentId));
  const providers = reported?.map((provider) =>
    withHostSupport(provider, serverConfig?.environment.platform, m),
  );
  const managedPolicy = serverConfig?.managedPolicy;
  return {
    providers,
    serverConfig,
    ...groupWelcomeAgents(providers, serverConfig?.settings, agentName, (provider) =>
      isManagedDriverAllowed(managedPolicy, provider.driver),
    ),
  };
}

const isImportSource = Schema.is(AgentSessionSource);

// The setup card opens below a long list, so bring it into view once.
const revealOnMount = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");

// Codex's card owns the choice between ChatGPT and the CLI, so the steps never change its mode.
const KEEP_SETUP_MODE = true;

type SetupTarget =
  | { kind: "registry" }
  | { kind: "steps"; instanceIds: ReadonlyArray<ProviderInstanceId> }
  | { kind: "codex" | "settings" | "terminal"; provider: ServerProvider };

const STATUS_ICON = {
  ready: CircleCheckIcon,
  checking: RefreshCwIcon,
  signIn: CircleAlertIcon,
  attention: CircleAlertIcon,
  outdated: CircleAlertIcon,
  failed: CircleXIcon,
  missing: CircleDashedIcon,
  installing: DownloadIcon,
  disabled: CircleOffIcon,
  unsupported: BanIcon,
} satisfies Record<WelcomeAgentStatus, unknown>;

// Rows keep the place they had when first listed, so a status change never moves the row in use.
function placeOf(order: ReadonlyArray<ProviderInstanceId>) {
  return (left: ServerProvider, right: ServerProvider) =>
    order.indexOf(left.instanceId) - order.indexOf(right.instanceId);
}

/**
 * Welcome's Agent row: readiness of the agents on one computer, one action each, and a recheck
 * that keeps the rest of the page. Checking sends no prompt. Set up installs and signs in on this
 * page where the computer can, one agent at a time, and through a terminal where it cannot.
 */
export function WelcomeAgents({
  environmentId,
  label,
  isPrimary,
  keptFolder,
  setupInstanceId,
  onImportSourceEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
  // The repository folder's name while one is chosen, which a failed check says it keeps.
  readonly keptFolder: string | null;
  // The agent to start setting up once its status has loaded.
  readonly setupInstanceId?: ProviderInstanceId | undefined;
  // The project scan only reads agents that are on, so turning one on can find more history.
  readonly onImportSourceEnabled: () => void;
}) {
  const { providers, serverConfig, checking, firstClass, found, available, readyCount } =
    useWelcomeAgents(environmentId);
  const everyAgent = [...firstClass, ...found, ...available];
  const gt = useGT();
  const titleId = useId();
  const navigate = useNavigate();
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [terminalSession, setTerminalSession] = useState<AgentTerminalSession | null>(null);
  // A replacement terminal waits for the previous PTY to finish opening and close.
  const setupQueueRef = useRef(Promise.resolve());
  const latestCheck = useRef<symbol | null>(null);
  const [pendingChecks, setPendingChecks] = useState<
    ReadonlyMap<ProviderInstanceId | undefined, symbol>
  >(new Map());
  const rechecking = pendingChecks.has(undefined);
  const [checkFailed, setCheckFailed] = useState(false);
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<SetupTarget | null>(null);
  const [codexSetupId, setCodexSetupId] = useState<ProviderInstanceId | null>(null);
  const [order, setOrder] = useState<ReadonlyArray<ProviderInstanceId>>([]);
  const unseen = [...found, ...available]
    .map((provider) => provider.instanceId)
    .filter((instanceId) => !order.includes(instanceId));
  if (unseen.length > 0) setOrder([...order, ...unseen]);
  const listed = [...firstClass, ...[...found].sort(placeOf([...order, ...unseen]))];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the environment to refresh its provider list when the environment changes
  useEffect(() => {
    if (canRefresh) void refreshProviders({ environmentId, input: {} });
  }, [canRefresh, environmentId, refreshProviders]);

  // Opened once the finished checks find nothing, since adding an agent is then the task. A first
  // status can be wrong, so this waits for the checks, and a later check never closes it.
  if (moreOpen === null && !checking && listed.length === 0) setMoreOpen(true);
  const showMore = moreOpen ?? false;
  const acpAllowed = isManagedDriverAllowed(serverConfig?.managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const stateOf = (provider: ServerProvider) => welcomeAgentState(provider, serverConfig?.settings);
  const needsInstallOrSignIn = (provider: ServerProvider) => {
    const state = stateOf(provider);
    return (
      isInstallableDriver(provider.driver) &&
      !isBrokenVersion(provider) &&
      (state === "install" || state === "signIn")
    );
  };
  // Codex's card also offers ChatGPT sign-in, which still works when the CLI check failed.
  // Codex setup stays mounted by instance while its status changes, so a sign-in that starts
  // after an install is not lost when the agent moves between groups or briefly leaves the list.
  const [lastCodex, setLastCodex] = useState<ServerProvider | null>(null);
  const listedCodex =
    codexSetupId === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === codexSetupId);
  if (listedCodex !== undefined && listedCodex !== lastCodex) setLastCodex(listedCodex);
  const codexSetupProvider = codexCardProvider({
    providers,
    instanceId: codexSetupId,
    last: lastCodex,
    settings: serverConfig?.settings,
  });
  // Once the card closes, a later status change does not reopen it and move the page.
  if (listedCodex !== undefined && codexSetupProvider === null) setCodexSetupId(null);

  // A failed read keeps the last confirmed status on screen and says so beside the rows.
  const recheck = async (instanceId?: ProviderInstanceId) => {
    if (!canRefresh) return;
    // All checks share one alert. A full refresh supersedes every pending row check.
    const check = Symbol();
    latestCheck.current = check;
    setPendingChecks((pending) =>
      new Map(instanceId === undefined ? undefined : pending).set(instanceId, check),
    );
    setCheckFailed(false);
    let failed = false;
    try {
      const result = await refreshProviders({
        environmentId,
        input: instanceId === undefined ? {} : { instanceId },
      });
      failed = result._tag === "Failure" && !isAtomCommandInterrupted(result);
    } catch {
      failed = true;
    }
    if (latestCheck.current === check) setCheckFailed(failed);
    setPendingChecks((pending) => {
      if (pending.get(instanceId) !== check) return pending;
      const next = new Map(pending);
      next.delete(instanceId);
      return next;
    });
  };

  const turnOn = async (provider: ServerProvider) => {
    // Set up can turn an agent on long after a render, so read the computer's latest settings.
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (config === null || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return false;
    const instance = config.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: setUpInstance(instance, KEEP_SETUP_MODE),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not turn on ${{ agent: agentName(provider) }}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return false;
    }
    void recheck(provider.instanceId);
    if (isImportSource(provider.driver)) onImportSourceEnabled();
    return true;
  };

  // What Set up does next for an agent. With no sign-in command to type, Settings signs in.
  const stepOf = (provider: ServerProvider): WelcomeSetupStep => {
    if (!isFirstClassAgentDriver(provider.driver)) return "done";
    const step = welcomeSetupStep(provider, serverConfig?.settings, KEEP_SETUP_MODE);
    const terminal = step === "terminalInstall" || step === "terminalSignIn";
    return terminal && !isInstallableDriver(provider.driver) ? "done" : step;
  };
  const setsUpHere = (provider: ServerProvider) => ["install", "signIn"].includes(stepOf(provider));
  const setsUpWithDownloads = (provider: ServerProvider) =>
    isFirstClassAgentDriver(provider.driver) && providerSetupGuide(provider.driver) !== null;
  // An installed agent whose check failed can still be fixed by signing in.
  const needsTerminal = (provider: ServerProvider) =>
    needsInstallOrSignIn(provider) ||
    (isInstallableDriver(provider.driver) &&
      ["signIn", "terminalSignIn"].includes(stepOf(provider)));
  const canSetUp = canManageProviders && serverConfig !== null;
  const setup = useWelcomeSetup({
    environmentId,
    setupModeLocked: () => KEEP_SETUP_MODE,
    turnOn: (provider) => turnOn(provider),
    finished: (instanceId) =>
      everyAgent.some(
        (provider) => provider.instanceId === instanceId && stepOf(provider) === "done",
      ),
    onCancel: (instanceId) => {
      if (terminalSession?.providerInstanceId === instanceId) setTerminalSession(null);
    },
  });
  const openId = openSetupAgent(setup.queue, (instanceId) =>
    everyAgent.some(
      (provider) => provider.instanceId === instanceId && stepOf(provider) !== "done",
    ),
  );
  // Codex waiting for a ChatGPT sign-in keeps its card, which Set up all leaves alone.
  const toSetUp = firstClass.filter(
    (provider) =>
      joinsSetUpAll(provider, stepOf(provider)) &&
      !(
        codexNeedsSetup(provider, serverConfig?.settings) &&
        readCodexSetupMode(
          serverConfig?.settings.providerInstances[provider.instanceId]?.config,
        ) === "managed"
      ),
  );

  const isQueued = (provider: ServerProvider) =>
    setup.queue.includes(provider.instanceId) && stepOf(provider) !== "done";

  // An install that ended leaves the setup's list first; the check that finds the agent comes after.
  const setupWorkOf = ({ instanceId }: ServerProvider) =>
    !setup.preparing.has(instanceId)
      ? null
      : setup.installs.has(instanceId)
        ? "installing"
        : "checking";

  const cardOpen = terminalSession !== null || codexSetupProvider !== null;
  const setupActive = cardOpen || openId !== null;
  const closeCard = () => {
    setTerminalSession(null);
    setCodexSetupId(null);
  };
  const closeSetup = () => {
    closeCard();
    for (const instanceId of setup.queue) setup.cancel(instanceId);
  };
  const selectSetup = (target: SetupTarget, confirmed = false) => {
    const continuing =
      target.kind === "terminal" &&
      !terminalSession &&
      (codexSetupProvider?.instanceId ?? openId) === target.provider.instanceId;
    // More agents join the queue behind the open one; anything else replaces it.
    const active = target.kind === "steps" ? cardOpen : setupActive;
    if (active && !continuing && !confirmed) {
      setPendingSwitch(target);
      return;
    }
    setPendingSwitch(null);
    if (target.kind === "steps") {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      closeCard();
      setup.start(target.instanceIds);
      return;
    }
    if (target.kind === "registry") {
      if (!acpAllowed || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      closeSetup();
      setAddingProvider(true);
      return;
    }
    const provider = everyAgent.find((p) => p.instanceId === target.provider.instanceId);
    if (!provider || provider.driver !== target.provider.driver) return;
    if (target.kind === "terminal") {
      if (provider.installed !== target.provider.installed || !needsTerminal(provider)) return;
      const session = createAgentTerminalSession(environmentId, provider, serverConfig, "welcome");
      if (!session) {
        toastManager.add({
          type: "error",
          title: gt`Check terminal access and the provider’s binary path.`,
        });
        return;
      }
      // The open agent's steps stay queued, so they are back if the terminal closes early.
      if (continuing) closeCard();
      else closeSetup();
      setTerminalSession(session);
    } else if (target.kind === "codex") {
      if (!codexNeedsSetup(provider, serverConfig?.settings)) return;
      closeSetup();
      setCodexSetupId(provider.instanceId);
    } else {
      closeSetup();
      void navigate({
        to: "/settings/providers",
        search: { environmentId, instanceId: provider.instanceId },
      });
    }
  };

  // A chat banner's Set up opens this page to set up its agent.
  const bannerSetupStartedRef = useRef(false);
  const bannerAgent = everyAgent.find((provider) => provider.instanceId === setupInstanceId);
  const startBannerSetup = useEffectEvent((provider: ServerProvider) => {
    bannerSetupStartedRef.current = true;
    if (codexNeedsSetup(provider, serverConfig?.settings)) setCodexSetupId(provider.instanceId);
    else if (stepOf(provider) !== "done") setup.start([provider.instanceId]);
  });
  const bannerAgentChecked = bannerAgent !== undefined && stateOf(bannerAgent) !== "checking";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Set up a chat banner asked for once the agent's status has loaded
  useEffect(() => {
    if (bannerSetupStartedRef.current || !canSetUp || !bannerAgentChecked) return;
    startBannerSetup(bannerAgent);
  }, [bannerAgent, bannerAgentChecked, canSetUp]);

  // One action per agent, the same in the list and in the grid. Setup opens for this instance.
  const actionFor = (provider: ServerProvider) => {
    const state = stateOf(provider);
    const name = agentName(provider);
    if (isQueued(provider)) {
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Cancel setup: ${{ agent: name }}`}
          onClick={() => setup.cancel(provider.instanceId)}
        >
          <T>Cancel</T>
        </Button>
      );
    }
    if (state === "checking") return null;
    if (state === "ready") {
      const busy = rechecking || pendingChecks.has(provider.instanceId);
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`${{ action: gt`Check` }}: ${{ agent: name }}`}
          disabled={busy || !canRefresh}
          onClick={() => void recheck(provider.instanceId)}
        >
          {busy ? gt`Checking…` : gt`Check`}
        </Button>
      );
    }
    const settingsAction = (actionLabel: string) => (
      <Button
        size="xs"
        variant="outline"
        onClick={setupActive ? () => selectSetup({ kind: "settings", provider }) : undefined}
        aria-label={gt`${{ action: actionLabel }}: ${{ agent: name }}`}
        render={
          setupActive ? undefined : (
            <Link
              to="/settings/providers"
              search={{ environmentId, instanceId: provider.instanceId }}
            />
          )
        }
      >
        {actionLabel}
      </Button>
    );
    const setUpAction = (
      <Button
        size="xs"
        variant="outline"
        aria-label={gt`Set up: ${{ agent: name }}`}
        disabled={!canSetUp}
        onClick={() => selectSetup({ kind: "steps", instanceIds: [provider.instanceId] })}
      >
        <T>Set up</T>
      </Button>
    );
    if (state === "disabled") {
      // Its row says what gets installed, so one click turns it on, installs it and signs in.
      if (setsUpWithDownloads(provider)) return setUpAction;
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Turn on: ${{ agent: name }}`}
          disabled={!canManageProviders || serverConfig === null}
          onClick={() => void turnOn(provider)}
        >
          <T>Turn on</T>
        </Button>
      );
    }
    // Settings updates a broken CLI the way it was installed, including a custom binary path.
    if (isBrokenVersion(provider))
      return settingsAction(gt({ context: "verb, updates an agent CLI" })`Update`);
    if (serverConfig !== null && codexNeedsSetup(provider, serverConfig.settings)) {
      const open = codexSetupId === provider.instanceId;
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Set up: ${{ agent: name }}`}
          aria-expanded={open}
          onClick={() => (open ? closeSetup() : selectSetup({ kind: "codex", provider }))}
        >
          <T>Set up</T>
        </Button>
      );
    }
    if (setsUpHere(provider) && (canSetUp || !needsInstallOrSignIn(provider))) return setUpAction;
    if (needsInstallOrSignIn(provider)) {
      return (
        <TerminalAction
          name={name}
          signIn={state === "signIn"}
          disabled={
            terminalSession?.providerInstanceId === provider.instanceId ||
            serverConfig === null ||
            !canOperateTerminal
          }
          onClick={() => selectSetup({ kind: "terminal", provider })}
        />
      );
    }
    return settingsAction(
      state === "signIn" ? gt`Sign in` : state === "attention" ? gt`Details` : gt`Set up`,
    );
  };

  // The open agent shows its steps, unless it is in the terminal; one behind it says it waits.
  const setupViewOf = (provider: ServerProvider) => {
    const view = { environmentId, provider, phase: stepOf(provider), setup };
    if (openId === provider.instanceId) {
      if (terminalSession?.providerInstanceId === provider.instanceId) return {};
      return {
        steps: (
          <AgentSetupSteps
            {...view}
            canSetUp={canSetUp}
            terminalAvailable={
              canOperateTerminal &&
              createAgentTerminalSession(environmentId, provider, serverConfig, "welcome") !== null
            }
            platform={serverConfig?.environment.platform.os ?? "unknown"}
            onOpenTerminal={() => selectSetup({ kind: "terminal", provider })}
          />
        ),
      };
    }
    return isQueued(provider) ? { note: <QueuedAgentNote {...view} /> } : {};
  };

  const notes = [
    !canOperateTerminal &&
    everyAgent.some(
      (provider) =>
        !(canSetUp && setsUpHere(provider)) &&
        (needsInstallOrSignIn(provider) || codexNeedsSetup(provider, serverConfig?.settings)),
    )
      ? gt`This connection cannot control terminals.`
      : null,
    !canManageProviders &&
    (acpAllowed ||
      everyAgent.some(
        (provider) =>
          stateOf(provider) === "disabled" ||
          setsUpHere(provider) ||
          codexNeedsSetup(provider, serverConfig?.settings),
      ))
      ? gt`This connection cannot manage agents.`
      : null,
  ].filter((note) => note !== null);

  const summary =
    readyCount > 0
      ? gt`${plural(
          { count: readyCount },
          {
            one: part`${{ count: readyCount }} agent ready on ${{ computer: label }}`,
            other: part`${{ count: readyCount }} agents ready on ${{ computer: label }}`,
          },
        )}`
      : checking
        ? gt`Checking ${{ computer: label }}…`
        : gt`No agent ready on ${{ computer: label }} yet`;

  return (
    <section className="s2-a02" data-stage2="A02" aria-labelledby={titleId}>
      <div className="s2-a02-head">
        <h2 id={titleId} className="s2-a02-title">
          {gt`Agents`}
        </h2>
        <p className="s2-a02-summary" role="status">
          {summary}
        </p>
        <Button
          size="xs"
          variant="ghost-muted"
          data-action="agents.check"
          disabled={rechecking || !canRefresh}
          onClick={() => void recheck()}
        >
          <RefreshCwIcon />
          {gt`Recheck agents`}
        </Button>
        {toSetUp.length > 1 ? (
          <Button
            size="xs"
            variant="outline"
            disabled={
              !canSetUp || toSetUp.every((provider) => setup.queue.includes(provider.instanceId))
            }
            onClick={() =>
              selectSetup({
                kind: "steps",
                instanceIds: toSetUp.map((provider) => provider.instanceId),
              })
            }
          >
            <T>Set up all</T>
          </Button>
        ) : null}
      </div>
      <p className="s2-a02-lede">{gt`You only need one ready agent. You can add more later.`}</p>
      {INSTALLABLE_DRIVERS.filter(
        (d) => !isManagedDriverAllowed(serverConfig?.managedPolicy, ProviderDriverKind.make(d)),
      ).map((d) => (
        <p key={d} className="s2-a02-note" role="status">
          <InfoIcon aria-hidden="true" />
          {gt`Organization policy restricts ${{ agent: d === "codex" ? "Codex" : "Claude" }}. Choose an allowed agent or contact your administrator.`}
        </p>
      ))}
      {checkFailed ? (
        <p className="s2-a02-problem" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <span>
            <span>{gt`Could not refresh agent status. Check the connection and try again.`}</span>{" "}
            {gt`Showing the last confirmed status.`}
            {keptFolder ? " " + gt`${{ folder: keptFolder }} stays selected.` : null}
          </span>
        </p>
      ) : null}
      {listed.length > 0 ? (
        <ul className="s2-a02-list" aria-label={gt`Agents on ${{ computer: label }}`}>
          {listed.map((provider) => (
            <AgentRow
              key={provider.instanceId}
              provider={provider}
              state={stateOf(provider)}
              setupWork={setupWorkOf(provider)}
              action={actionFor(provider)}
              {...setupViewOf(provider)}
            />
          ))}
        </ul>
      ) : null}
      {notes.map((note) => (
        <p key={note} className="s2-a02-note">
          <InfoIcon aria-hidden="true" />
          {note}
        </p>
      ))}
      <Collapsible open={showMore} onOpenChange={setMoreOpen}>
        <CollapsibleTrigger
          render={<button type="button" className="s2-a02-more" />}
          data-lead={listed.length > 0 ? undefined : ""}
        >
          <PlusIcon aria-hidden="true" />
          <span className="s2-a02-more-label">
            {listed.length > 0 ? gt`Add more agents` : gt`Set up an agent`}
          </span>
          {showMore ? <span /> : <AgentLogoStack providers={available} acp={acpAllowed} />}
          <ChevronDownIcon aria-hidden="true" className="s2-a02-turn" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          {available.length > 0 ? (
            <ul className="s2-a02-list s2-a02-grid">
              {available.map((provider) => (
                <AgentRow
                  key={provider.instanceId}
                  provider={provider}
                  state={stateOf(provider)}
                  setupWork={setupWorkOf(provider)}
                  compact
                  action={actionFor(provider)}
                  {...setupViewOf(provider)}
                />
              ))}
            </ul>
          ) : null}
          {acpAllowed ? (
            <div className="s2-a02-registry">
              <span className="s2-a02-mark" aria-hidden="true">
                <ACPRegistryIcon className="size-4" />
              </span>
              <span className="s2-a02-registry-text">
                <T>More agents in the ACP Registry</T>
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={!canManageProviders}
                onClick={() => selectSetup({ kind: "registry" })}
              >
                <T>Browse</T>
              </Button>
            </div>
          ) : null}
        </CollapsiblePanel>
      </Collapsible>
      <AlertDialog
        open={pendingSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSwitch(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Switch agent setup?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {terminalSession
                ? gt`Switching closes this terminal and stops any command still running.`
                : gt`Switching closes the current setup. You may need to restart sign-in.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              onClick={() => {
                if (pendingSwitch) selectSetup(pendingSwitch, true);
              }}
            >
              {gt`Switch setup`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {codexSetupProvider !== null && serverConfig !== null && !terminalSession ? (
        <div key={codexSetupProvider.instanceId} ref={revealOnMount} className="s2-a02-card">
          <div className="flex justify-end">
            <Button size="xs" variant="ghost-muted" onClick={closeSetup}>
              <T>Close setup</T>
            </Button>
          </div>
          <OnboardingCodexSetup
            environmentId={environmentId}
            provider={codexSetupProvider}
            serverConfig={serverConfig}
            onUseCli={() => {
              // Settings handles what is left, such as a custom path with no CLI in it.
              if (stepOf(codexSetupProvider) === "done")
                selectSetup({ kind: "settings", provider: codexSetupProvider }, true);
              else if (canSetUp) {
                closeCard();
                setup.start([codexSetupProvider.instanceId]);
              } else selectSetup({ kind: "terminal", provider: codexSetupProvider });
            }}
          />
        </div>
      ) : null}
      {isPrimary ? <CliPathSetup /> : null}
      {terminalSession !== null ? (
        <AgentSetupTerminal
          key={`${terminalSession.environmentId}:${terminalSession.providerInstanceId}:${terminalSession.driver}`}
          session={terminalSession}
          setupQueueRef={setupQueueRef}
          onCommandFinished={() => void recheck(terminalSession.providerInstanceId)}
          onClose={() => {
            closeCard();
            void recheck();
          }}
        />
      ) : null}
      {addingProvider ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={label}
          showMoreProviders
          onOpenChange={setAddingProvider}
          onCreated={(_instanceId, driver) => {
            void recheck();
            // A new Claude Code, Codex, or Pi instance can bring more history to import.
            if (isImportSource(driver)) onImportSourceEnabled();
          }}
        />
      ) : null}
    </section>
  );
}

// A quiet preview of what the fold holds; the names are inside it.
function AgentLogoStack({
  providers,
  acp,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly acp: boolean;
}) {
  if (providers.length === 0 && !acp) return <span />;
  return (
    <span className="s2-a02-logos" aria-hidden>
      {providers.slice(0, 6).map((provider) => (
        <ProviderInstanceIcon
          key={provider.instanceId}
          driverKind={provider.driver}
          displayName={agentName(provider)}
          iconClassName="size-3.5"
        />
      ))}
      {acp ? <ACPRegistryIcon className="size-3.5" /> : null}
    </span>
  );
}

function useStatusWord() {
  const gt = useGT();
  return (status: WelcomeAgentStatus) => {
    switch (status) {
      case "ready":
        return gt({ context: "agent status" })`Ready`;
      case "checking":
        return gt`Checking…`;
      case "signIn":
        return gt`Not signed in`;
      case "attention":
        return gt`Needs attention`;
      case "outdated":
        return gt`Update needed`;
      case "failed":
        return gt`Could not check`;
      case "missing":
        return gt`Not installed`;
      case "installing":
        return gt({ context: "agent status" })`Installing`;
      case "disabled":
        return gt`Turned off`;
      case "unsupported":
        return gt`Not supported here`;
    }
  };
}

function AgentRow({
  provider,
  state,
  setupWork,
  action,
  note = null,
  steps = null,
  compact = false,
}: {
  readonly provider: ServerProvider;
  readonly state: ReturnType<typeof welcomeAgentState>;
  readonly setupWork: "installing" | "checking" | null;
  readonly action: ReactNode;
  // What a queued agent waits for, in place of its status detail.
  readonly note?: ReactNode;
  // An open agent's setup steps, below its row.
  readonly steps?: ReactNode;
  // A row in the "Add more agents" grid: the button carries the state, so no detail line.
  readonly compact?: boolean;
}) {
  const name = agentName(provider);
  const gt = useGT();
  const messages = useMessages();
  const statusWord = useStatusWord();
  const status = welcomeAgentStatus(provider, state, setupWork);
  const StatusIcon = STATUS_ICON[status];
  // Claude Code and Codex tiles show Install or Set up; other agents that are on say why not.
  const brokenMessage = isBrokenVersion(provider)
    ? (provider.compatibilityAdvisory?.message ?? null)
    : null;
  const guide = isProviderAvailable(provider) ? providerSetupGuide(provider.driver) : null;
  // Set up starts the download, so the row says what that is before the click.
  const setupDetail =
    guide === null || steps
      ? null
      : (state === "disabled" && !provider.installed) ||
          (state === "install" && provider.setup?.canInstall)
        ? messages(guide.installs)
        : state === "install" || state === "signIn"
          ? (provider.message ?? null)
          : null;
  const detail =
    setupDetail ??
    (state === "install"
      ? isInstallableDriver(provider.driver) || !compact
        ? null
        : gt`Not installed`
      : compact || state === "ready" || state === "checking" || state === "signIn"
        ? null
        : state === "attention"
          ? (provider.unavailableReason ??
            brokenMessage ??
            provider.message ??
            getProviderSummary(provider, messages).headline)
          : (brokenMessage ?? getProviderSummary(provider, messages).headline));
  const account =
    state === "ready" && provider.auth.status === "authenticated"
      ? providerAuthLabel(provider.auth, messages)
      : null;
  const vague = state === "attention" && !provider.unavailableReason && !brokenMessage;
  // Ready and still-checking rows in the grid have no action, so their word takes its place.
  const shown =
    action ??
    (compact && (state === "ready" || state === "checking") ? (
      <span className="s2-a02-state" data-tone={WELCOME_AGENT_TONE[status]}>
        {statusWord(status)}
      </span>
    ) : null);
  const row = (
    <li
      className="s2-a02-row"
      data-status={status}
      data-compact={compact ? "" : undefined}
      data-instance={provider.instanceId}
    >
      <span className="s2-a02-mark" aria-hidden="true">
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={name}
          iconClassName={compact ? "size-4" : "size-[18px]"}
        />
      </span>
      <div className="s2-a02-text">
        <span className="s2-a02-name">{name}</span>
        {account ? <span className="s2-a02-account">{account}</span> : null}
        {note ? <span className="s2-a02-reason">{note}</span> : null}
        {!note && vague && detail ? (
          <details className="s2-a02-details">
            <summary>{gt`Status details`}</summary>
            <span className="s2-a02-raw">{detail}</span>
          </details>
        ) : null}
        {!note && detail ? (
          <span className="s2-a02-reason" data-full={setupDetail === null ? undefined : ""}>
            {vague ? gt`Open Providers & models to check the CLI path and sign-in.` : detail}
          </span>
        ) : null}
      </div>
      {compact ? null : (
        <span className="s2-a02-state" data-tone={WELCOME_AGENT_TONE[status]}>
          <StatusIcon aria-hidden="true" />
          {statusWord(status)}
        </span>
      )}
      {shown ? <span className="s2-a02-verb">{shown}</span> : null}
    </li>
  );
  if (!steps) return row;
  return (
    <>
      {row}
      <li className="s2-a02-steps">{steps}</li>
    </>
  );
}

// The ChatGPT card and the CLI card stay one card, so either choice can be undone here.
function OnboardingCodexSetup({
  environmentId,
  provider,
  serverConfig,
  onUseCli,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly serverConfig: AgentTerminalServerConfig;
  // The CLI is this instance's mode already, and the user asked to install it or sign in.
  readonly onUseCli: () => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const instanceId = provider.instanceId;
  const instance = serverConfig.settings.providerInstances[instanceId] ?? {
    driver: provider.driver,
    config: {},
  };
  const config =
    instance.config !== null && typeof instance.config === "object" ? instance.config : {};
  const mode = readCodexSetupMode(config);
  const changeMode = async (setupMode: "managed" | "existing") => {
    // Leaving ChatGPT for the CLI only checks it; installing or signing in needs another click.
    const unchanged = mode === setupMode && provider.enabled;
    if (unchanged) {
      if (setupMode === "existing") onUseCli();
      return true;
    }
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return false;
    // One-instance upsert keeps a provider another client added in the meantime.
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: { ...instance, enabled: true, config: { ...config, enabled: true, setupMode } },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save Codex setup`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
    }
    return result._tag === "Success";
  };
  return (
    <CodexSetupSection
      presentation="onboarding"
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      mode={mode}
      enabled={provider.enabled}
      readOnly={!canManageProviders}
      existingCliDisabled={!canManageProviders && !canOperateTerminal}
      displayName={agentName(provider)}
      onModeChange={changeMode}
    />
  );
}

function TerminalAction({
  name,
  signIn,
  disabled,
  onClick,
}: {
  readonly name: string;
  readonly signIn: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const label = signIn ? gt`Sign in` : gt`Install`;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`${{ action: label }}: ${{ agent: name }}`}
      disabled={disabled}
      onClick={onClick}
    >
      <TerminalIcon className="size-3.5" />
      {label}
    </Button>
  );
}

/** The desktop app links `t3` on a fresh install; this puts its folder on PATH when it is not. */
function CliPathSetup() {
  const { state, busy, run } = useDesktopCliCommand();
  const setup = state?.pathSetup;
  if (!setup) return null;
  return (
    <div className="s2-a02-registry">
      <span className="s2-a02-mark" aria-hidden="true">
        <TerminalIcon className="size-4" />
      </span>
      <p className="s2-a02-registry-text">
        {setup.added ? (
          <T>
            Added to <Var>{setup.file}</Var>. Open a new terminal to use{" "}
            <code className="font-mono">t3</code>.
          </T>
        ) : (
          <T>
            Use <code className="font-mono">t3</code> from any terminal. Adds one line to{" "}
            <Var>{setup.file}</Var>.
          </T>
        )}
      </p>
      {setup.added ? null : (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => run("addToPath")}>
          <T>Add to PATH</T>
        </Button>
      )}
    </div>
  );
}
