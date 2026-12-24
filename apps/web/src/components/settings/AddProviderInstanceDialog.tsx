import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  HardDriveIcon,
  LockIcon,
  PackageIcon,
  RotateCcwIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { msg, T, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { containsSignInAddress } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  type AcpRegistrySearchAgent,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  ProviderInstanceId,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  isManagedDriverAllowed,
  secretSettingsFields,
} from "@t3tools/contracts";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { normalizeProviderAccentColor } from "../../providerInstances";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";
import { Dialog } from "../ui/dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { providerClients } from "./providerDriverMeta";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { ProviderSettingsForm, deriveProviderSettingsFields } from "./ProviderSettingsForm";
import { WizardPanel, WizardPopup, WizardFooter } from "../ui/wizard";
import { AddProviderWizardHeader } from "./AddProviderWizard";
import {
  addedProviderConfig,
  duplicateLabelOwner,
  findSavedAdd,
  freeProviderLabel,
  getProviderIdentityDraft,
  localOpenCodeAccounts,
  readConfigString,
  sameDriverLabels,
  updateProviderIdentityDraft,
  type ProviderIdentityDraft,
  type UnansweredAdd,
} from "./AddProviderInstanceDialog.logic";
import {
  ACP_REGISTRY_SEARCH_INPUT_ID,
  AcpRegistrySearchStep,
  useAcpRegistrySearch,
} from "./AcpRegistrySearchStep";
import {
  CodexDeviceSignInStep,
  ProviderWizardAuthenticationStep,
} from "./ProviderWizardAuthenticationStep";
import { resolveOfficialAcpRegistryIconUrl } from "./AcpRegistryIcon";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { MultipleAccountsNote } from "./MultipleAccountsNote";
import { PROVIDER_BADGE_TEXT, ProviderEnvironmentSection } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const DEFAULT_DRIVER_OPTION = providerClients.definitions[0]!;
const ACP_REGISTRY_OPTION = providerClients.get(ACP_REGISTRY_DRIVER_KIND) ?? DEFAULT_DRIVER_OPTION;
const DRIVER_OPTIONS = providerClients.definitions.filter(
  (option) => option.driverKind !== ACP_REGISTRY_DRIVER_KIND,
);
const FEATURED_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured !== false);
const MORE_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured === false);
const EMPTY_CONFIG_DRAFT: Record<string, unknown> = {};
const LOCAL_ACP_DRAFT: Record<string, unknown> = { source: "local", commandArgs: [] };
const LABEL_INPUT_ID = "add-provider-label";
const INSTANCE_ID_INPUT_ID = "add-provider-instance-id";
const LOCAL_ID_PREFIX = "add-provider-acpRegistry-local";
const REGISTRY_MANUAL_ID_PREFIX = "add-provider-acpRegistry-manual";
const withoutSource = (key: string) => key !== "source";

type Source = "supported" | "registry" | "local";
type Phase = "idle" | "preparing" | "saving";

function validateInstanceId(
  id: string,
  existing: ReadonlySet<string>,
  resolve: MessageResolver,
): string | null {
  if (id.length === 0) return resolve(msg("Enter an ID for this provider."));
  if (id.length > 64) return resolve(msg("Shorten the ID to 64 characters or fewer."));
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return resolve(msg("Start the ID with a letter, then use only letters, digits, '-' or '_'."));
  }
  if (existing.has(id))
    return resolve(msg`Another provider already uses '${{ id }}'. Choose a different ID.`);
  return null;
}

function ProviderOptionGrid({
  options,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly value: ProviderDriverKind;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
}) {
  const m = useMessages();
  return (
    <RadioGroupPrimitive
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      className="mh-set-agent-options grid gap-x-2 gap-y-0.5"
    >
      {options.map((option) => (
        <RadioPrimitive.Root key={option.driverKind} value={option.driverKind}>
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span data-name="">{option.label}</span>
          {option.badgeLabel ? (
            <small>{m(PROVIDER_BADGE_TEXT.get(option.badgeLabel) ?? option.badgeLabel)}</small>
          ) : null}
          <RadioPrimitive.Indicator aria-hidden>
            <CheckIcon />
          </RadioPrimitive.Indicator>
        </RadioPrimitive.Root>
      ))}
    </RadioGroupPrimitive>
  );
}

function Problem({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <p id={id} role="alert" className="s2-b02-problem">
      <CircleAlertIcon aria-hidden />
      <span>{children}</span>
    </p>
  );
}

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  readonly onOpenAccountSettings?: (instanceId: ProviderInstanceId) => void;
  /** Opens with "Show more" expanded, so every supported provider is in view. */
  readonly showMoreProviders?: boolean;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
  onOpenAccountSettings,
  showMoreProviders: initialShowMoreProviders = false,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);

  // Drivers the administrator's policy leaves out are not offered at all.
  const managedPolicy = useManagedPolicy(environmentId);
  const featuredDriverOptions = FEATURED_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const moreDriverOptions = MORE_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const supportedAllowed = featuredDriverOptions.length + moreDriverOptions.length > 0;
  const acpRegistryAllowed = isManagedDriverAllowed(managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const sources: ReadonlyArray<Source> = [
    ...(supportedAllowed ? (["supported"] as const) : []),
    ...(acpRegistryAllowed ? (["registry", "local"] as const) : []),
  ];

  const [source, setSource] = useState<Source>(() => sources[0] ?? "supported");
  const [driver, setDriver] = useState<ProviderDriverKind>(
    () => (featuredDriverOptions[0] ?? moreDriverOptions[0])?.driverKind ?? DEFAULT_DRIVER_KIND,
  );
  const [showMoreProviders, setShowMoreProviders] = useState(
    initialShowMoreProviders || featuredDriverOptions.length === 0,
  );
  const [identityByChoice, setIdentityByChoice] = useState<Record<string, ProviderIdentityDraft>>(
    {},
  );
  const [selectedAcp, setSelectedAcp] = useState<AcpRegistrySearchAgent | null>(null);
  const [registryManual, setRegistryManual] = useState(false);
  const [registryManualDraft, setRegistryManualDraft] = useState(EMPTY_CONFIG_DRAFT);
  // The local program stays as entered while the registry is explored, and the other way round.
  const [localDraft, setLocalDraft] = useState(LOCAL_ACP_DRAFT);
  const [localEnvironment, setLocalEnvironment] = useState<
    ReadonlyArray<ProviderInstanceEnvironmentVariable>
  >([]);
  const [configByDriver, setConfigByDriver] = useState<Record<string, Record<string, unknown>>>({});
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  // A field is checked when it is left; its message steps aside while it is typed again.
  const [checkedFields, setCheckedFields] = useState<ReadonlySet<string>>(new Set());
  const [fixingField, setFixingField] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  // Keeps which add failed, so Try again repeats that one.
  const [addError, setAddError] = useState<{
    message: string;
    signIn: "default" | "device";
  } | null>(null);
  const [created, setCreated] = useState<{
    instanceId: ProviderInstanceId;
    // Kept from the add: the free name moves on once the saved provider takes it.
    name: string;
    deviceConfig?: Record<string, unknown>;
  } | null>(null);
  const [unansweredAdds, setUnansweredAdds] = useState<ReadonlyArray<UnansweredAdd>>([]);
  const [addingChatGptAccount, setAddingChatGptAccount] = useState(false);
  // Outlives that step, so Back and returning cannot make a second account.
  const unansweredChatGptAccount = useState<ProviderInstanceId | null>(null);
  // A ChatGPT account signs in on its own dialog, so callers hear of it once that closes.
  const chatGptAccountRef = useRef<ProviderInstanceId | null>(null);
  // Set once the dialog closes, so a late preparation or save never acts on a closed dialog.
  const closedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an unmount closes the dialog for late async continuations
  useLayoutEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
    };
  }, []);

  const registry = useAcpRegistrySearch(
    environmentId,
    source === "registry" && !registryManual && !created && !addingChatGptAccount,
  );

  const driverKind = source === "supported" ? driver : ACP_REGISTRY_DRIVER_KIND;
  const driverOption = providerClients.get(driverKind) ?? DEFAULT_DRIVER_OPTION;
  const manualAgentId = readConfigString(registryManualDraft, "agentId");
  const localCommandPath = readConfigString(localDraft, "commandPath");
  const choiceKey =
    source === "supported"
      ? driver
      : source === "local"
        ? "local"
        : registryManual
          ? "registry-manual"
          : selectedAcp
            ? `registry:${selectedAcp.id}`
            : "registry";
  const baseLabel =
    source === "supported"
      ? driverOption.label
      : source === "local"
        ? gt`Local ACP`
        : registryManual
          ? manualAgentId || ACP_REGISTRY_OPTION.label
          : (selectedAcp?.name ?? ACP_REGISTRY_OPTION.label);
  const identity = getProviderIdentityDraft(identityByChoice, choiceKey);
  const savedInstances = settings.providerInstances ?? {};
  const retried = unansweredAdds.filter(
    (add) => add.instanceId === identity.instanceIdOverride && add.instance.driver === driverKind,
  );
  // Once the settings show the add being retried, it must not count against its own name and ID.
  // A policy that owns this driver's launch settings also rules out ChatGPT's own runtime.
  const driverLocks = managedInstanceLocks(managedPolicy, driverKind, m);
  const savedAdd = findSavedAdd(savedInstances, retried, {
    secretFields: secretSettingsFields(driverOption.settingsSchema),
    locks: driverLocks,
  });
  const providerInstances = savedAdd
    ? Object.fromEntries(
        Object.entries(savedInstances).filter(([id]) => id !== savedAdd.instanceId),
      )
    : savedInstances;
  // Reserve Codex/Claude default ids because they run before configuration; other unconfigured
  // slots are available.
  const existingIds = new Set(["codex", "claudeAgent", ...Object.keys(providerInstances)]);
  const takenLabels = sameDriverLabels(providerInstances, driverKind, driverOption.label);
  const defaultLabel = freeProviderLabel(baseLabel, takenLabels.values());
  const label = identity.label ?? defaultLabel;
  const accentColor = identity.accentColor;
  // A name with no Latin letters or digits makes no ID of its own.
  const fallbackInstanceId = source === "supported" ? driver : `${ACP_REGISTRY_DRIVER_KIND}_custom`;
  const baseInstanceId =
    source === "supported" ||
    (source === "registry" && (registryManual || !selectedAcp) && !manualAgentId)
      ? fallbackInstanceId
      : deriveInstanceId(ACP_REGISTRY_DRIVER_KIND, baseLabel) || fallbackInstanceId;
  const instanceId =
    identity.instanceIdOverride ??
    deriveAvailableInstanceId(
      (candidate) =>
        identity.label === null ||
        !candidate.trim() ||
        candidate.trim() === baseLabel ||
        candidate.trim() === driverOption.label
          ? baseInstanceId
          : deriveInstanceId(driverKind, candidate) || fallbackInstanceId,
      label,
      existingIds,
    );
  const driverSettingsFields =
    source === "supported" ? deriveProviderSettingsFields(driverOption, undefined, m) : [];
  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const deviceLocked =
    driverLocks?.configKeys.has("shadowHomePath") || driverLocks?.configKeys.has("homePath");
  const customOpenCodeServer =
    driver === "opencode" && !!readConfigString(configDraft, "serverUrl");
  const goAccounts =
    driverKind === "opencode" && onOpenAccountSettings
      ? localOpenCodeAccounts(providerInstances)
      : [];
  const driverForm = (include: (key: string) => boolean) => (
    <SettingsGroup variant="plain">
      <ProviderSettingsForm
        definition={driverOption}
        value={configDraft}
        idPrefix={`add-provider-${driver}`}
        include={include}
        onChange={(next) =>
          setConfigByDriver((existing) => ({ ...existing, [driver]: next ?? EMPTY_CONFIG_DRAFT }))
        }
        managed={driverLocks && { keys: driverLocks.configKeys, reason: driverLocks.reason }}
        environmentId={environmentId}
      />
    </SettingsGroup>
  );

  // Problems, in the order the sheet shows them.
  const selectionProblem =
    source === "local"
      ? localCommandPath
        ? null
        : gt`Enter the program to run.`
      : source === "registry" && !(registryManual ? manualAgentId : selectedAcp)
        ? gt`Choose an agent, or enter one manually.`
        : null;
  const duplicate = duplicateLabelOwner(takenLabels, label);
  const labelProblem = !label.trim()
    ? gt`Enter a name for this provider.`
    : duplicate
      ? gt`Another ${{ provider: driverOption.label }} provider on ${{ environment: environmentLabel }} is already called “${{ name: duplicate.label }}”. Use a different name so you can tell them apart.`
      : null;
  const instanceIdError = validateInstanceId(instanceId, existingIds, m);
  const shown = (field: string, problem: string | null) =>
    problem !== null && (hasAttemptedSubmit || checkedFields.has(field)) && fixingField !== field;
  const showSelectionProblem = hasAttemptedSubmit && selectionProblem !== null;
  const showLabelProblem = shown("label", labelProblem);
  const showInstanceIdError = shown("id", instanceIdError);

  const busy = phase !== "idle";
  const isRegistryAgent = source === "registry";
  const selectedAgentName = registryManual ? manualAgentId : selectedAcp?.name;

  const setIdentityDraft = (update: Partial<ProviderIdentityDraft>) =>
    setIdentityByChoice((existing) => updateProviderIdentityDraft(existing, choiceKey, update));
  const typed = (field: string) => setFixingField(field);
  const left = (field: string) => {
    setCheckedFields((current) => new Set(current).add(field));
    setFixingField((current) => (current === field ? null : current));
  };
  const resetAttempt = () => {
    setHasAttemptedSubmit(false);
    setAddError(null);
    registry.clearPrepareError();
  };
  const chooseSource = (next: Source) => {
    setSource(next);
    resetAttempt();
  };
  const selectDriver = (value: string) => {
    setDriver(ProviderDriverKind.make(value));
    resetAttempt();
  };
  const selectRegistryAgent = (agent: AcpRegistrySearchAgent) => {
    setSelectedAcp(agent);
    resetAttempt();
  };
  const close = (next: boolean) => {
    // Usage navigates away on creation, and Settings opens a second copy of the sign-in terminal
    // that competes with this one. Both wait for the wizard's own sign-in step to end.
    const signedInHere = created?.instanceId ?? chatGptAccountRef.current;
    if (!next && !closedRef.current && signedInHere) onCreated?.(signedInHere, driverKind);
    if (!next) closedRef.current = true;
    onOpenChange(next);
  };

  const focusFirstProblem = () => {
    const target = selectionProblem
      ? source === "local"
        ? `${LOCAL_ID_PREFIX}-commandPath`
        : registryManual
          ? `${REGISTRY_MANUAL_ID_PREFIX}-agentId`
          : ACP_REGISTRY_SEARCH_INPUT_ID
      : labelProblem
        ? LABEL_INPUT_ID
        : INSTANCE_ID_INPUT_ID;
    document.getElementById(target)?.focus();
  };

  const finishAdd = ({ instanceId: addedId, instance, signIn }: UnansweredAdd) => {
    const name = instance.displayName ?? driverOption.label;
    setUnansweredAdds([]);
    setAddError(null);
    if (signIn) {
      const { config } = instance;
      setCreated({
        instanceId: addedId,
        name,
        ...(signIn === "device" ? { deviceConfig: config as Record<string, unknown> } : {}),
      });
      setPhase("idle");
      return;
    }
    onCreated?.(addedId, instance.driver);
    toastManager.add({
      type: "success",
      title: gt`Provider added`,
      description: gt`${{ provider: name }} was added as '${{ instanceId: addedId }}'.`,
    });
    onOpenChange(false);
  };

  const create = async (
    prepared: AcpRegistrySearchAgent | null,
    signIn: "default" | "device" = "default",
  ) => {
    const config =
      source === "supported"
        ? addedProviderConfig(driver, configDraft, signIn)
        : source === "local"
          ? localDraft
          : prepared
            ? (() => {
                const registryIconUrl = resolveOfficialAcpRegistryIconUrl(prepared.icon);
                return {
                  agentId: prepared.id,
                  distribution: "auto",
                  ...(registryIconUrl ? { registryIconUrl } : {}),
                };
              })()
            : registryManualDraft;
    const normalizedAccentColor = normalizeProviderAccentColor(accentColor);
    const instance: ProviderInstanceConfig = {
      driver: driverKind,
      enabled: true,
      ...(label.trim().length > 0 ? { displayName: label.trim() } : {}),
      ...(normalizedAccentColor ? { accentColor: normalizedAccentColor } : {}),
      ...(Object.keys(config).length > 0 ? { config } : {}),
      ...(source === "local" && localEnvironment.length > 0
        ? { environment: localEnvironment }
        : {}),
    };
    const add: UnansweredAdd = {
      instanceId: ProviderInstanceId.make(instanceId),
      instance,
      signIn: signIn === "device" ? "device" : isRegistryAgent ? "agent" : null,
    };
    setPhase("saving");
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: add.instanceId,
      instance,
    });
    // A dialog closed during the save must not act on whatever opened after it.
    if (closedRef.current) return;
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      const unknown = isAtomCommandOutcomeUnknown(result);
      if (unknown) {
        setUnansweredAdds((adds) => [...adds, add]);
        // Holds the ID still, so settings that show this add cannot move the retry to a new one.
        setIdentityDraft({ instanceIdOverride: instanceId });
      }
      setPhase("idle");
      setAddError({
        message: unknown
          ? gt`The server did not answer. Try again checks for it first.`
          : error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`Nothing was saved. Try again.`,
        signIn,
      });
      return;
    }
    finishAdd(add);
  };

  const handleAdd = async (signIn: "default" | "device" = "default") => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (busy || created || !isManagedDriverAllowed(managedPolicy, driverKind)) return;
    if (
      signIn === "device" &&
      (driverKind !== "codex" ||
        deviceLocked ||
        !readEnvironmentScope(environmentId, AuthTerminalOperateScope))
    )
      return;
    // The unanswered add did save: carry on from it instead of adding another.
    if (savedAdd && savedAdd.instanceId === instanceId) {
      finishAdd(savedAdd);
      return;
    }
    setHasAttemptedSubmit(true);
    setFixingField(null);
    setAddError(null);
    if (selectionProblem !== null || labelProblem !== null || instanceIdError !== null) {
      focusFirstProblem();
      return;
    }
    if (source === "registry" && !registryManual && selectedAcp) {
      // Choosing an entry downloads nothing; it is prepared only now that the add is confirmed.
      setPhase("preparing");
      const prepared = await registry.prepare(selectedAcp);
      if (closedRef.current) return;
      if (prepared === null) {
        setPhase("idle");
        return;
      }
      await create(prepared);
      return;
    }
    await create(null, signIn);
  };
  const addOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.defaultPrevented || event.key !== "Enter" || event.repeat) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    void handleAdd();
  };

  if (addingChatGptAccount) {
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onBack={() => setAddingChatGptAccount(false)}
        unanswered={unansweredChatGptAccount}
        onClose={() => close(false)}
        onAccountCreated={(id) => {
          chatGptAccountRef.current = id;
        }}
      />
    );
  }

  const sameDriverNames = [...takenLabels.values()];
  const sourceText: Record<Source, { label: string; hint: string; icon: ReactNode }> = {
    supported: {
      label: gt`Supported provider`,
      hint: gt`A provider codeQomposer runs directly on ${{ environment: environmentLabel }}`,
      icon: <HardDriveIcon aria-hidden />,
    },
    registry: {
      label: gt`ACP Registry`,
      hint: gt`Find an agent that speaks ACP`,
      icon: <PackageIcon aria-hidden />,
    },
    local: {
      label: gt`Local ACP command`,
      hint: gt`An ACP program already on ${{ environment: environmentLabel }}`,
      icon: <SquareTerminalIcon aria-hidden />,
    },
  };
  const effect =
    source === "supported"
      ? driver === "codex"
        ? gt`Uses the Codex setup already on ${{ environment: environmentLabel }}. Nothing is installed.`
        : gt`Uses the ${{ provider: driverOption.label }} program on ${{ environment: environmentLabel }}. Nothing is installed now.`
      : source === "local"
        ? localCommandPath
          ? gt`Runs ${{ program: localCommandPath }} only when you start a conversation with it.`
          : null
        : selectedAcp && !registryManual
          ? selectedAcp.distribution === "binary"
            ? gt`${{ environment: environmentLabel }} downloads ${{ name: selectedAcp.name }} ${{ version: selectedAcp.version }} from the registry when you add it.`
            : gt`${{ environment: environmentLabel }} prepares ${{ name: selectedAcp.name }} ${{ version: selectedAcp.version }} from the registry when you add it.`
          : null;
  const chosenName =
    created?.name ??
    (source === "supported"
      ? driverOption.label
      : source === "local"
        ? gt`Local ACP command`
        : selectedAgentName || ACP_REGISTRY_OPTION.label);
  // Adding Codex closes the dialog; only its CLI route, once taken, has a sign-in step here.
  const signsInHere = isRegistryAgent || created !== null;
  const unconfirmed = retried.some((add) => add.instanceId === instanceId);

  return (
    <Dialog open={open} onOpenChange={close}>
      {/* One size for every step: wide enough for the sign-in terminal. */}
      <WizardPopup size="wide" height="fixed">
        <AddProviderWizardHeader
          title={gt`Add provider`}
          name={chosenName}
          icon={
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={chosenName}
              iconClassName="size-5"
              acpRegistryAgentId={
                isRegistryAgent ? (registryManual ? manualAgentId : selectedAcp?.id) : undefined
              }
              acpRegistryIconUrl={
                isRegistryAgent && !registryManual ? (selectedAcp?.icon ?? undefined) : undefined
              }
            />
          }
          environmentLabel={environmentLabel}
          steps={[
            gt({ context: "wizard step" })`Provider`,
            signsInHere ? gt`Sign in` : gt`Sign in later`,
          ]}
          currentStep={created ? 1 : 0}
        />

        {created?.deviceConfig ? (
          <CodexDeviceSignInStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={created.instanceId}
            expectedConfig={created.deviceConfig}
            onFinish={() => close(false)}
          />
        ) : created ? (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={created.instanceId}
            onFinish={() => close(false)}
          />
        ) : (
          <>
            <WizardPanel>
              <div className="mh-set-agent-form s2-b02" data-stage2="B02">
                {!canManageProviders ? (
                  <p className="s2-b02-note" data-tone="wait" id="add-provider-read-only">
                    <LockIcon aria-hidden />
                    <span>
                      {gt`You can view ${{ environment: environmentLabel }} but not add providers to it.`}
                    </span>
                  </p>
                ) : null}

                <fieldset className="s2-b02-body" disabled={busy}>
                  {sources.length > 1 ? (
                    <fieldset className="s2-b02-sources">
                      <legend>
                        <T>Where it comes from</T>
                      </legend>
                      {sources.map((candidate) => (
                        <label key={candidate} className="s2-b02-source">
                          <input
                            type="radio"
                            name="add-provider-source"
                            value={candidate}
                            checked={source === candidate}
                            onChange={() => chooseSource(candidate)}
                          />
                          {sourceText[candidate].icon}
                          <span className="s2-b02-text">
                            <b>{sourceText[candidate].label}</b>
                            <small>{sourceText[candidate].hint}</small>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  ) : null}

                  {source === "supported" ? (
                    <section className="s2-b02-part" aria-labelledby="add-instance-driver-label">
                      <h3 id="add-instance-driver-label" className="sr-only">
                        {gt({ context: "wizard step" })`Provider`}
                      </h3>
                      {featuredDriverOptions.length > 0 ? (
                        <ProviderOptionGrid
                          options={featuredDriverOptions}
                          value={driver}
                          disabled={busy}
                          onValueChange={selectDriver}
                          aria-labelledby="add-instance-driver-label"
                        />
                      ) : null}
                      {moreDriverOptions.length > 0 ? (
                        <Collapsible open={showMoreProviders} onOpenChange={setShowMoreProviders}>
                          <CollapsibleTrigger
                            render={<button type="button" className="mh-set-fold-title" />}
                          >
                            <ChevronRightIcon aria-hidden />
                            {showMoreProviders ? gt`Show less` : gt`Show more`}
                          </CollapsibleTrigger>
                          {/* WizardPanel already animates its height, so the fold opens without its own. */}
                          <CollapsiblePanel animate={false}>
                            <ProviderOptionGrid
                              options={moreDriverOptions}
                              value={driver}
                              disabled={busy}
                              onValueChange={selectDriver}
                              aria-label={gt`More providers`}
                            />
                          </CollapsiblePanel>
                        </Collapsible>
                      ) : null}
                      <MultipleAccountsNote environmentId={environmentId} driver={driver} />
                      {sameDriverNames.length > 0 ? (
                        <p className="s2-b02-hint" data-tone="info">
                          {sameDriverNames.length > 2
                            ? gt`${{ environment: environmentLabel }} already has ${{ count: sameDriverNames.length }} ${{ provider: driverOption.label }} providers. This adds another one with its own name and ID.`
                            : gt`${{ environment: environmentLabel }} already has ${{ names: sameDriverNames.join(", ") }}. This adds another ${{ provider: driverOption.label }} with its own name and ID.`}
                        </p>
                      ) : null}
                      {driver === "codex" ? (
                        <>
                          <div className="s2-b02-row">
                            {!driverLocks?.configKeys.has("setupMode") ? (
                              <ChatGptConnectionButton
                                size="sm"
                                disabled={busy || !canManageProviders}
                                onClick={() => {
                                  if (readEnvironmentScope(environmentId, AuthProvidersManageScope))
                                    setAddingChatGptAccount(true);
                                }}
                              />
                            ) : null}
                            <Button
                              type="button"
                              size="sm-multiline"
                              variant="outline"
                              aria-describedby="add-codex-device-hint"
                              disabled={
                                busy || !canManageProviders || !canOperateTerminal || deviceLocked
                              }
                              onClick={() => void handleAdd("device")}
                            >
                              <SquareTerminalIcon aria-hidden />
                              <T>Add and sign in with Codex CLI</T>
                            </Button>
                          </div>
                          <p id="add-codex-device-hint" className="s2-b02-hint">
                            {deviceLocked ? (
                              driverLocks?.reason
                            ) : !canOperateTerminal ? (
                              gt`This connection cannot control terminals.`
                            ) : (
                              <T>
                                Run <code>codex login --device-auth</code> to use a device code.
                                Sign-in stays separate unless you choose a profile in Advanced.
                              </T>
                            )}
                          </p>
                        </>
                      ) : null}
                      {driver === "opencode" ? (
                        customOpenCodeServer ? (
                          <p className="s2-b02-hint">
                            <T>
                              Configure OpenCode Go on your custom server. This form only saves Go
                              keys for local OpenCode.
                            </T>
                          </p>
                        ) : (
                          <>
                            {driverForm((key) => key === "goApiKey")}
                            <p className="s2-b02-hint">
                              <T>
                                You can also add your key later under Overview → Account settings →
                                OpenCode Go API key.
                              </T>
                            </p>
                            {onOpenAccountSettings && goAccounts.length > 0 ? (
                              <div className="s2-b02-row">
                                {goAccounts.map(([id]) => (
                                  <Button
                                    key={id}
                                    type="button"
                                    variant="link"
                                    size="sm-multiline"
                                    disabled={busy}
                                    onClick={() => {
                                      close(false);
                                      onOpenAccountSettings(ProviderInstanceId.make(id));
                                    }}
                                  >
                                    {gt`Open account settings for ${{ name: takenLabels.get(id) ?? id }}`}
                                  </Button>
                                ))}
                              </div>
                            ) : null}
                          </>
                        )
                      ) : null}
                      {driverSettingsFields.length > 0 ? (
                        <Collapsible>
                          <CollapsibleTrigger
                            render={<button type="button" className="mh-set-fold-title" />}
                          >
                            <ChevronRightIcon aria-hidden />
                            {gt`Advanced`}
                          </CollapsibleTrigger>
                          <CollapsiblePanel animate={false}>
                            {driverForm((key) => driver !== "opencode" || key !== "goApiKey")}
                          </CollapsiblePanel>
                        </Collapsible>
                      ) : null}
                    </section>
                  ) : null}

                  {source === "registry" && !registryManual ? (
                    <>
                      <AcpRegistrySearchStep
                        environmentId={environmentId}
                        environmentLabel={environmentLabel}
                        registry={registry}
                        providerInstances={providerInstances}
                        selectedId={selectedAcp?.id ?? null}
                        disabled={busy}
                        onSelect={selectRegistryAgent}
                        onManualConfiguration={() => {
                          setRegistryManual(true);
                          resetAttempt();
                        }}
                        onLocalConfiguration={() => chooseSource("local")}
                        keptLocalPath={localCommandPath}
                      />
                      {selectedAcp ? (
                        <div className="mh-set-agent-picked">
                          <div>
                            <b>{selectedAcp.name}</b>
                            <span>
                              {gt`Version ${{ version: selectedAcp.version }}, ${{ distribution: selectedAcp.distribution }}`}
                            </span>
                          </div>
                          {selectedAcp.website ? (
                            <a
                              aria-label={gt`Docs for ${{ name: selectedAcp.name }} (${{ id: selectedAcp.id }})`}
                              href={selectedAcp.website}
                              rel="noreferrer"
                              target="_blank"
                            >
                              <T>Docs</T>
                            </a>
                          ) : null}
                          {selectedAcp.repository ? (
                            <a
                              aria-label={gt`Source for ${{ name: selectedAcp.name }} (${{ id: selectedAcp.id }})`}
                              href={selectedAcp.repository}
                              rel="noreferrer"
                              target="_blank"
                            >
                              {gt({ context: "link to source code" })`Source`}
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : null}

                  {source === "registry" && registryManual ? (
                    <section className="s2-b02-part" aria-labelledby="add-provider-manual-heading">
                      <div className="s2-b02-part-head">
                        <h3 id="add-provider-manual-heading">
                          <T>Enter manually</T>
                        </h3>
                        <Button
                          onClick={() => {
                            setRegistryManual(false);
                            resetAttempt();
                          }}
                          size="xs"
                          variant="ghost-muted"
                        >
                          <T>Search registry</T>
                        </Button>
                        <p>{gt`Name an agent from the registry by its ID.`}</p>
                      </div>
                      <SettingsGroup variant="plain">
                        <ProviderSettingsForm
                          definition={ACP_REGISTRY_OPTION}
                          value={registryManualDraft}
                          idPrefix={REGISTRY_MANUAL_ID_PREFIX}
                          include={withoutSource}
                          onChange={(next) => setRegistryManualDraft(next ?? EMPTY_CONFIG_DRAFT)}
                          environmentId={environmentId}
                          problem={
                            showSelectionProblem && selectionProblem
                              ? { key: "agentId", message: selectionProblem }
                              : undefined
                          }
                        />
                      </SettingsGroup>
                    </section>
                  ) : null}

                  {source === "local" ? (
                    <section className="s2-b02-part" aria-labelledby="add-provider-local-heading">
                      <div className="s2-b02-part-head">
                        <h3 id="add-provider-local-heading">
                          <T>Local ACP command</T>
                        </h3>
                        <p>
                          {gt`Run an agent program already installed on ${{ environment: environmentLabel }}.`}
                        </p>
                      </div>
                      <SettingsGroup variant="plain">
                        <ProviderSettingsForm
                          definition={ACP_REGISTRY_OPTION}
                          value={localDraft}
                          idPrefix={LOCAL_ID_PREFIX}
                          include={withoutSource}
                          onChange={(next) => setLocalDraft({ ...next, source: "local" })}
                          environmentId={environmentId}
                          problem={
                            showSelectionProblem && selectionProblem
                              ? { key: "commandPath", message: selectionProblem }
                              : undefined
                          }
                        />
                        <ProviderEnvironmentSection
                          environment={localEnvironment}
                          onChange={setLocalEnvironment}
                          secretSources={secretSources}
                          environmentId={environmentId}
                        />
                      </SettingsGroup>
                    </section>
                  ) : null}

                  {source === "registry" && !registryManual && showSelectionProblem ? (
                    <Problem id="add-provider-selection-error">{selectionProblem}</Problem>
                  ) : null}

                  <section className="s2-b02-part" aria-labelledby="add-provider-identity-heading">
                    <div className="s2-b02-part-head">
                      <h3 id="add-provider-identity-heading">
                        <T>Name and ID</T>
                      </h3>
                    </div>
                    <SettingsGroup variant="plain">
                      <SettingsRow
                        title={
                          <label htmlFor={LABEL_INPUT_ID}>
                            <T>Display name</T>
                          </label>
                        }
                        description={
                          <span id="add-provider-label-description">
                            {containsSignInAddress(label)
                              ? gt`The model picker hides email addresses. Use a nickname, such as Work or Personal.`
                              : gt`What this provider is called in lists and in the model picker.`}
                          </span>
                        }
                        status={
                          showLabelProblem ? (
                            <Problem id="add-provider-label-error">{labelProblem}</Problem>
                          ) : undefined
                        }
                        control={
                          <Input
                            id={LABEL_INPUT_ID}
                            aria-describedby={
                              showLabelProblem
                                ? "add-provider-label-description add-provider-label-error"
                                : "add-provider-label-description"
                            }
                            aria-invalid={showLabelProblem || undefined}
                            size="sm"
                            className="w-full"
                            placeholder={gt`e.g. Work`}
                            autoComplete="off"
                            value={label}
                            onChange={(event) => {
                              typed("label");
                              setIdentityDraft({ label: event.target.value });
                            }}
                            onKeyDown={addOnEnter}
                            onBlur={() => left("label")}
                          />
                        }
                      />
                      <SettingsRow
                        title={
                          <label htmlFor={INSTANCE_ID_INPUT_ID}>
                            <T>Instance ID</T>
                          </label>
                        }
                        description={
                          <span id="add-provider-instance-id-description">
                            <T>
                              Identifies it in the settings file. Letters, digits, '-' or '_'. It
                              cannot change later.
                            </T>
                          </span>
                        }
                        status={
                          showInstanceIdError ? (
                            <Problem id="add-provider-instance-id-error">{instanceIdError}</Problem>
                          ) : undefined
                        }
                        control={
                          <Input
                            id={INSTANCE_ID_INPUT_ID}
                            aria-describedby={
                              showInstanceIdError
                                ? "add-provider-instance-id-description add-provider-instance-id-error"
                                : "add-provider-instance-id-description"
                            }
                            size="sm"
                            className="w-full"
                            placeholder={`${driverKind}_work`}
                            autoComplete="off"
                            spellCheck={false}
                            value={instanceId}
                            onChange={(event) => {
                              typed("id");
                              setIdentityDraft({ instanceIdOverride: event.target.value });
                            }}
                            onKeyDown={addOnEnter}
                            onBlur={() => left("id")}
                            aria-invalid={showInstanceIdError || undefined}
                          />
                        }
                      />
                      <SettingsRow
                        title={gt`Accent color`}
                        description={gt`Optional. Tells this provider apart from others that share its icon.`}
                        control={
                          <ProviderAccentColorPicker
                            displayName={label || driverOption.label}
                            value={accentColor || undefined}
                            onCommit={(value) => setIdentityDraft({ accentColor: value })}
                            layout="inline"
                          />
                        }
                      />
                    </SettingsGroup>
                  </section>

                  <section className="s2-b02-effects" aria-labelledby="add-provider-effects">
                    <h4 id="add-provider-effects">
                      <T>When you add it</T>
                    </h4>
                    <ul>
                      <li>
                        {gt`Adds one provider to ${{ environment: environmentLabel }}. Your other providers stay as they are.`}
                      </li>
                      {effect ? <li>{effect}</li> : null}
                      <li>
                        {isRegistryAgent
                          ? gt`Then you can sign in to it, or skip and sign in later from its row.`
                          : gt`After adding a provider, open its account settings to check sign-in options.`}
                      </li>
                    </ul>
                  </section>
                </fieldset>
              </div>
            </WizardPanel>

            {/* Outside the scrolling panel, so progress and failures stay in view. */}
            {phase !== "idle" || addError ? (
              <div className="s2-b02 max-h-[min(12rem,25dvh)] shrink-0 overflow-y-auto px-6">
                {phase === "preparing" ? (
                  <div className="s2-b02-outcome" data-tone="busy" role="status">
                    <Spinner aria-hidden />
                    <div>
                      <p className="s2-b02-outcome-title">
                        {gt`Preparing ${{ name: selectedAgentName ?? label }} on ${{ environment: environmentLabel }}…`}
                      </p>
                      <p>
                        <T>Nothing is added until it is ready. Cancel stops the add.</T>
                      </p>
                    </div>
                  </div>
                ) : phase === "saving" ? (
                  <p className="sr-only" role="status">
                    {gt`Adding ${{ name: label }} on ${{ environment: environmentLabel }}…`}
                  </p>
                ) : addError ? (
                  <div className="s2-b02-outcome" data-tone="bad" role="alert">
                    <CircleAlertIcon aria-hidden />
                    <div>
                      <p className="s2-b02-outcome-title">
                        {unconfirmed
                          ? gt`Could not confirm that ${{ name: label.trim() || driverOption.label }} was added on ${{ environment: environmentLabel }}.`
                          : gt`Could not add ${{ name: label.trim() || driverOption.label }} on ${{ environment: environmentLabel }}.`}
                      </p>
                      <p className="[overflow-wrap:anywhere]">
                        {addError.message} <T>Your setup is kept.</T>
                      </p>
                      <div className="s2-b02-row">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={!canManageProviders}
                          onClick={() => void handleAdd(addError.signIn)}
                        >
                          <RotateCcwIcon aria-hidden />
                          <T>Try again</T>
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <WizardFooter
              leading={
                <Button
                  variant="ghost-muted"
                  size="sm"
                  disabled={phase === "saving"}
                  onClick={() => close(false)}
                >
                  {gt`Cancel`}
                </Button>
              }
            >
              <Button
                variant="you"
                size="sm"
                disabled={busy || !canManageProviders}
                aria-describedby={!canManageProviders ? "add-provider-read-only" : undefined}
                onClick={() => void handleAdd()}
              >
                {busy ? <Spinner aria-hidden /> : null}
                {phase === "preparing"
                  ? selectedAcp?.distribution === "binary"
                    ? gt`Downloading`
                    : gt`Preparing`
                  : phase === "saving"
                    ? gt`Adding…`
                    : isRegistryAgent
                      ? gt`Continue to sign-in`
                      : gt`Add provider`}
              </Button>
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
