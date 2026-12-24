import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { PlusIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";

import { formatDesktopSshTarget } from "./EnvironmentRow";
import { Input } from "../ui/input";
import { CommandShortcut } from "../ui/command";
import {
  Autocomplete,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Button } from "../ui/button";
import { AnimatedHeight } from "../AnimatedHeight";
import { environmentCatalog } from "~/connection/catalog";
import {
  connectPairing as connectPairingAtom,
  connectSshEnvironment as connectSshEnvironmentAtom,
} from "~/connection/onboarding";
import { useEnvironmentQuery } from "~/state/query";
import { desktopSshHostsStateAtom, filterDiscoveredSshHosts } from "~/state/desktopSshHosts";
import { type EnvironmentPresentation, useRelayEnvironmentDiscovery } from "~/state/environments";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { useAtomCommand } from "../../state/use-atom-command";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
} from "../../keybindings";
import {
  manualSshTargetProblems,
  parseManualDesktopSshTarget,
  parsePairingUrlFields,
  parseRemotePairingFields,
  remotePairingProblems,
  formatDesktopSshConnectionError,
} from "./ConnectionsSettings.logic";

const SSH_PROTOCOL_NAME = "SSH";
const EMPTY_DISCOVERED_SSH_HOSTS: ReadonlyArray<DesktopDiscoveredSshHost> = [];
// known_hosts can list one host on several ports. Its own bracketed form keeps an IPv6
// host's port separate from the address; no portless known_hosts entry has that form.
const sshHostSuggestionValue = (target: DesktopDiscoveredSshHost) =>
  target.port === null ? target.alias : `[${target.alias}]:${target.port}`;

type Field = "host" | "pairingCode" | "port";
type FieldProblems = Partial<Record<Field, string>>;

/** A labelled field, with what it is for or what is wrong with it underneath. */
function FormField({
  id,
  label,
  help,
  problem,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly help?: ReactNode;
  readonly problem: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="mh-set-machine-field">
      <label htmlFor={id} className="mh-set-machine-label">
        {label}
      </label>
      {children}
      {problem !== undefined ? (
        <p id={`${id}-note`} className="mh-set-machine-problem">
          {problem}
        </p>
      ) : help ? (
        <p id={`${id}-note`} className="mh-set-machine-help">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export function AddEnvironmentDialog({
  open,
  hideTrigger = false,
  prefill = null,
  routeTarget,
  error,
  savedEnvironments,
  onOpenChange,
  onErrorChange,
}: {
  readonly open: boolean;
  readonly hideTrigger?: boolean;
  /** A machine the user chose elsewhere to pair with; they supply only the pairing code. */
  readonly prefill?: AddEnvironmentPrefill | null;
  readonly routeTarget: EnvironmentPresentation | null;
  readonly error: string | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onErrorChange: (error: string | null) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const messages = useMessages();
  const desktopBridge = window.desktopBridge;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const connectSshEnvironment = useAtomCommand(connectSshEnvironmentAtom, {
    reportFailure: false,
  });
  const registerEnvironment = useAtomCommand(environmentCatalog.register, {
    reportFailure: false,
  });
  const relayDiscoveryState = useRelayEnvironmentDiscovery();
  const savedDesktopSshEnvironmentKeys = (() => {
    const keys = new Set<string>();
    for (const environment of savedEnvironments) {
      const profile = environment.entry.profile;
      if (
        environment.entry.target._tag !== "SshConnectionTarget" ||
        Option.isNone(profile) ||
        profile.value._tag !== "SshConnectionProfile"
      ) {
        continue;
      }
      const target = profile.value.target;
      keys.add(target.alias);
      keys.add(formatDesktopSshTarget(target));
    }
    return keys;
  })();
  const [savedBackendMode, setSavedBackendMode] = useState<"remote" | "ssh">("remote");
  const [savedBackendHost, setSavedBackendHost] = useState(prefill?.host ?? "");
  const [savedBackendPairingCode, setSavedBackendPairingCode] = useState("");
  const [savedBackendSshHost, setSavedBackendSshHost] = useState("");
  const [savedBackendSshUsername, setSavedBackendSshUsername] = useState("");
  const [savedBackendSshPort, setSavedBackendSshPort] = useState("");
  const [sshHostSuggestionsOpen, setSshHostSuggestionsOpen] = useState(false);
  const [problems, setProblems] = useState<FieldProblems>({});
  const formId = useId();
  const [isAddingSavedBackend, setIsAddingSavedBackend] = useState(false);
  const savedBackendSessionRef = useRef(0);
  const isSshDiscoveryActive = desktopBridge !== undefined && open && savedBackendMode === "ssh";
  const desktopSshHosts = useEnvironmentQuery(
    isSshDiscoveryActive ? desktopSshHostsStateAtom : null,
    messages,
  );
  // The discovery atom is kept alive across dialog opens, so re-read SSH config
  // each time the SSH tab is shown; stale hosts stay visible while it refreshes.
  const refreshDesktopSshHosts = desktopSshHosts.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads desktop SSH config through the bridge each time the SSH tab is shown
  useEffect(() => {
    if (isSshDiscoveryActive) refreshDesktopSshHosts();
  }, [isSshDiscoveryActive, refreshDesktopSshHosts]);
  const discoveredSshHosts = desktopSshHosts.data ?? EMPTY_DISCOVERED_SSH_HOSTS;
  const unsavedDiscoveredSshHosts = discoveredSshHosts.filter((target) => {
    const address = formatDesktopSshTarget(target);
    return (
      !savedDesktopSshEnvironmentKeys.has(target.alias) &&
      (target.source === "ssh-config" || !savedDesktopSshEnvironmentKeys.has(address))
    );
  });
  const filteredDiscoveredSshHosts = filterDiscoveredSshHosts(
    unsavedDiscoveredSshHosts,
    savedBackendSshHost,
  );
  const isLoadingDiscoveredSshHosts = desktopSshHosts.isPending && desktopSshHosts.data === null;
  const discoveredSshHostsError = desktopSshHosts.error;
  const hasSshHostSuggestionContent =
    desktopBridge !== undefined &&
    (isLoadingDiscoveredSshHosts || unsavedDiscoveredSshHosts.length > 0);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      savedBackendSessionRef.current += 1;
      setSavedBackendMode("remote");
      setSavedBackendHost(prefill?.host ?? "");
      setSavedBackendPairingCode("");
      setSavedBackendSshHost("");
      setSavedBackendSshUsername("");
      setSavedBackendSshPort("");
      setProblems({});
    }
    onOpenChange(nextOpen);
  };
  const connectSavedBackendSshTarget = async (target: DesktopSshEnvironmentTarget) => {
    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    const expected = routeTarget ?? prefill;
    const result = await connectSshEnvironment({
      target,
      label: "",
      ...(expected ? { expectedEnvironmentId: expected.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (session === savedBackendSessionRef.current && !isAtomCommandInterrupted(result)) {
        onErrorChange(formatDesktopSshConnectionError(squashAtomCommandFailure(result), m));
      }
      setIsAddingSavedBackend(false);
      return;
    }

    if (session !== savedBackendSessionRef.current) {
      setIsAddingSavedBackend(false);
      return;
    }
    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: routeTarget ? gt`Route added` : gt`Environment connected`,
      description: routeTarget
        ? gt`${{ environment: routeTarget.label }} can now be reached over SSH ${{ host: target.alias }}.`
        : gt`${{ host: target.alias }} is ready over an SSH tunnel.`,
    });
    setIsAddingSavedBackend(false);
  };

  const handleAddSavedBackend = async () => {
    if (savedBackendMode === "ssh") {
      let target: DesktopSshEnvironmentTarget;
      try {
        target = parseManualDesktopSshTarget(
          {
            host: savedBackendSshHost,
            username: savedBackendSshUsername,
            port: savedBackendSshPort,
          },
          m,
        );
      } catch (error) {
        onErrorChange(formatDesktopSshConnectionError(error, m));
        return;
      }

      await connectSavedBackendSshTarget(target);
      return;
    }

    setIsAddingSavedBackend(true);
    onErrorChange(null);
    const session = savedBackendSessionRef.current;
    let remotePairingInput: ReturnType<typeof parseRemotePairingFields>;
    try {
      remotePairingInput = parseRemotePairingFields(
        {
          host: savedBackendHost,
          pairingCode: savedBackendPairingCode,
        },
        m,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`Check the address and the code, then try again.`;
      onErrorChange(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: routeTarget ? gt`Could not add the route` : gt`Could not add the environment`,
          description: message,
        }),
      );
      setIsAddingSavedBackend(false);
      return;
    }

    const expected = routeTarget ?? prefill;
    const result = await connectPairing({
      ...remotePairingInput,
      ...(expected ? { expectedEnvironmentId: expected.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message =
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`Check the address and the code, then try again.`;
        onErrorChange(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: routeTarget ? gt`Could not add the route` : gt`Could not add the environment`,
            description: message,
          }),
        );
      }
      setIsAddingSavedBackend(false);
      return;
    }

    if (session !== savedBackendSessionRef.current) {
      setIsAddingSavedBackend(false);
      return;
    }
    handleOpenChange(false);
    toastManager.add(
      routeTarget
        ? {
            type: "success",
            title: gt`Route added`,
            description: gt`${{ environment: routeTarget.label }} now has another way to connect.`,
          }
        : {
            type: "success",
            title: gt`Environment added`,
            description: gt`It is saved here and reconnects when the app starts.`,
          },
    );
    setIsAddingSavedBackend(false);
  };

  const handleSelectSshHostSuggestion = async (target: DesktopDiscoveredSshHost) => {
    if (isAddingSavedBackend || !desktopBridge) return;

    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    setSavedBackendSshHost(target.alias);
    let resolved: DesktopSshEnvironmentTarget;
    try {
      resolved = await desktopBridge.resolveSshHost(target.alias);
    } catch (error) {
      if (session === savedBackendSessionRef.current) {
        onErrorChange(formatDesktopSshConnectionError(error, m));
      }
      setIsAddingSavedBackend(false);
      return;
    }
    if (session !== savedBackendSessionRef.current) {
      setIsAddingSavedBackend(false);
      return;
    }
    if (target.port !== null) resolved = { ...resolved, port: target.port };
    setSavedBackendSshUsername(resolved.username ?? "");
    setSavedBackendSshPort(resolved.port === null ? "" : String(resolved.port));
    await connectSavedBackendSshTarget(resolved);
  };

  const handleSavedBackendSshHostKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    const isSshHostPopupVisible = sshHostSuggestionsOpen && hasSshHostSuggestionContent;
    if (isSshHostPopupVisible) {
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: { modelPickerOpen: false },
      });
      const index = threadJumpIndexFromCommand(command ?? "");
      const target = index === null ? undefined : filteredDiscoveredSshHosts[index];
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        setSshHostSuggestionsOpen(false);
        void handleSelectSshHostSuggestion(target);
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
  };

  const currentProblems = (): FieldProblems =>
    savedBackendMode === "ssh"
      ? manualSshTargetProblems(
          {
            host: savedBackendSshHost,
            username: savedBackendSshUsername,
            port: savedBackendSshPort,
          },
          messages,
        )
      : remotePairingProblems(
          { host: savedBackendHost, pairingCode: savedBackendPairingCode },
          messages,
        );
  const clearProblem = (...fields: ReadonlyArray<Field>) => {
    if (fields.every((field) => problems[field] === undefined)) return;
    setProblems(
      Object.fromEntries(
        Object.entries(problems).filter(([field]) => !fields.includes(field as Field)),
      ),
    );
  };
  // An empty field is only reported when the form is sent.
  const checkField = (field: Field, value: string) => {
    if (value.trim().length === 0) return;
    const problem = currentProblems()[field];
    if (problem !== undefined) setProblems({ ...problems, [field]: problem });
  };
  const submit = () => {
    if (isAddingSavedBackend) return;
    const found = currentProblems();
    setProblems(found);
    const [first] = Object.keys(found);
    if (first !== undefined) {
      document.getElementById(`${formId}-${first}`)?.focus();
      return;
    }
    void handleAddSavedBackend();
  };
  /** Ties a field to its note, and marks it when the note is a problem. */
  const noteProps = (field: Field, hasHelp: boolean) => ({
    id: `${formId}-${field}`,
    "aria-invalid": problems[field] === undefined ? undefined : true,
    "aria-describedby":
      hasHelp || problems[field] !== undefined ? `${formId}-${field}-note` : undefined,
  });

  const handleSavedBackendHostChange = (value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    clearProblem("host", ...(parsedPairingUrl ? (["pairingCode"] as const) : []));
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      return;
    }
    setSavedBackendHost(value);
  };
  const relayRouteOffer =
    routeTarget !== null &&
    !routeTarget.relayManaged &&
    relayDiscoveryState.environments.has(routeTarget.environmentId)
      ? relayDiscoveryState.environments.get(routeTarget.environmentId)!.environment
      : null;
  const addRelayRoute = async () => {
    if (relayRouteOffer === null || routeTarget === null) return;
    setIsAddingSavedBackend(true);
    const result = await registerEnvironment(
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget({
          environmentId: relayRouteOffer.environmentId,
          label: routeTarget.label,
        }),
      }),
    );
    setIsAddingSavedBackend(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        onErrorChange(
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The route was not added. Try again.`,
        );
      }
      return;
    }
    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: gt`Route added`,
      description: gt`${{ environment: routeTarget.label }} falls back to T3 Connect when its other routes are unreachable.`,
    });
  };
  const renderRemoteFields = () => (
    <div className="mh-set-machine-form">
      {relayRouteOffer !== null ? (
        <div className="mh-set-notice">
          <p>
            <T>This machine is on your T3 Connect account. Use it as a fallback route.</T>
          </p>
          <div>
            <Button
              size="xs"
              variant="outline"
              disabled={isAddingSavedBackend}
              onClick={() => void addRelayRoute()}
            >
              <T>Add T3 Connect</T>
            </Button>
          </div>
        </div>
      ) : null}
      <FormField
        id={`${formId}-host`}
        label={<T>Host</T>}
        help={<T>The machine's address, or a whole pairing link to fill both fields.</T>}
        problem={problems.host}
      >
        <Input
          {...noteProps("host", true)}
          dir="ltr"
          value={savedBackendHost}
          onChange={(event) => handleSavedBackendHostChange(event.target.value)}
          placeholder="backend.example.com"
          disabled={isAddingSavedBackend}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
      <FormField
        id={`${formId}-pairingCode`}
        label={<T>Pairing code</T>}
        problem={problems.pairingCode}
      >
        <Input
          {...noteProps("pairingCode", false)}
          data-broadcast-field
          value={savedBackendPairingCode}
          onChange={(event) => {
            clearProblem("pairingCode");
            setSavedBackendPairingCode(event.target.value);
          }}
          placeholder={gt`PAIRCODE`}
          disabled={isAddingSavedBackend}
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
    </div>
  );
  const renderSshFields = () => (
    <div className="mh-set-machine-form">
      <FormField
        id={`${formId}-host`}
        label={<T>SSH host or alias</T>}
        help={
          discoveredSshHostsError
            ? gt`Your SSH hosts could not be listed. ${{ reason: discoveredSshHostsError }}`
            : null
        }
        problem={problems.host}
      >
        <Autocomplete
          items={filteredDiscoveredSshHosts}
          itemToStringValue={sshHostSuggestionValue}
          mode="none"
          openOnInputClick
          open={sshHostSuggestionsOpen}
          onOpenChange={setSshHostSuggestionsOpen}
          value={savedBackendSshHost}
          onValueChange={(value, eventDetails) => {
            clearProblem("host");
            setSavedBackendSshHost(value);
            if (eventDetails.reason !== "item-press") return;

            const target = filteredDiscoveredSshHosts.find(
              (host) => sshHostSuggestionValue(host) === value,
            );
            if (target) void handleSelectSshHostSuggestion(target);
          }}
        >
          <AutocompleteInput
            {...noteProps("host", discoveredSshHostsError !== null)}
            onKeyDown={handleSavedBackendSshHostKeyDown}
            onBlur={() => checkField("host", savedBackendSshHost)}
            placeholder={gt`Search hosts or type devbox`}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
          {hasSshHostSuggestionContent ? (
            <AutocompletePopup>
              {isLoadingDiscoveredSshHosts ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">
                  <T>Loading hosts…</T>
                </div>
              ) : filteredDiscoveredSshHosts.length > 0 ? (
                <AutocompleteList scrollAreaClassName="max-h-72">
                  {filteredDiscoveredSshHosts.map((target, index) => {
                    const address = formatDesktopSshTarget(target);
                    const shortcutCommand = index < 9 ? threadJumpCommandForIndex(index) : null;
                    const shortcutLabel = shortcutCommand
                      ? shortcutLabelForCommand(keybindings, shortcutCommand, navigator.platform)
                      : null;
                    return (
                      <AutocompleteItem
                        key={`${target.alias}:${target.hostname}:${target.port ?? ""}`}
                        value={target}
                        className="h-8 min-h-8 whitespace-nowrap"
                      >
                        <span className="min-w-0 truncate text-sm font-medium">{target.alias}</span>
                        {address !== target.alias ? (
                          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                            {address}
                          </span>
                        ) : (
                          <span className="flex-1" />
                        )}
                        {shortcutLabel ? (
                          <CommandShortcut className="shrink-0">{shortcutLabel}</CommandShortcut>
                        ) : null}
                      </AutocompleteItem>
                    );
                  })}
                </AutocompleteList>
              ) : (
                <AutocompleteEmpty className="break-all">
                  <T>
                    No hosts match "<Var>{savedBackendSshHost.trim()}</Var>".
                  </T>
                </AutocompleteEmpty>
              )}
            </AutocompletePopup>
          ) : null}
        </Autocomplete>
      </FormField>
      <FormField id={`${formId}-username`} label={<T>Username (optional)</T>} problem={undefined}>
        <Input
          id={`${formId}-username`}
          value={savedBackendSshUsername}
          onChange={(event) => setSavedBackendSshUsername(event.target.value)}
          placeholder="root"
          disabled={isAddingSavedBackend}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
      <FormField id={`${formId}-port`} label={<T>Port (optional)</T>} problem={problems.port}>
        <Input
          {...noteProps("port", false)}
          value={savedBackendSshPort}
          onChange={(event) => {
            clearProblem("port");
            setSavedBackendSshPort(event.target.value);
          }}
          onBlur={() => checkField("port", savedBackendSshPort)}
          placeholder="22"
          inputMode="numeric"
          disabled={isAddingSavedBackend}
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {!hideTrigger && (
        <DialogTrigger
          render={
            <Button size="sm">
              <PlusIcon aria-hidden />
              <T>Add environment</T>
            </Button>
          }
        />
      )}
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {routeTarget
              ? gt`Add a route to ${{ environment: routeTarget.label }}`
              : prefill
                ? gt`Connect to ${{ environment: prefill.label }}`
                : gt`Add environment`}
          </DialogTitle>
          <DialogDescription>
            {routeTarget ? (
              gt`Pair this machine again over another address, such as its Tailscale name. It joins the existing routes instead of adding a second machine.`
            ) : savedBackendMode === "ssh" ? (
              gt`Connect this app to another machine you can reach over SSH.`
            ) : prefill ? (
              gt`Create a pairing code on ${{ environment: prefill.label }}, in its Settings under Sharing and access or with \`t3 auth pairing create\`, and enter it here.`
            ) : (
              <T>
                Connect this app to another machine that runs codeQomposer. On that machine, create
                a link under Sharing and access or run <code>t3 pair</code>.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="mh-set-machine-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {desktopBridge ? (
              <div className="mh-set-machine-field">
                <ToggleGroup
                  aria-label={gt`How to connect`}
                  aria-describedby={`${formId}-mode-note`}
                  value={[savedBackendMode]}
                  disabled={isAddingSavedBackend}
                  onValueChange={([mode]) => {
                    if (mode !== "remote" && mode !== "ssh") return;
                    onErrorChange(null);
                    setProblems({});
                    setSavedBackendMode(mode);
                  }}
                >
                  <Toggle value="remote">
                    <T>Remote link</T>
                  </Toggle>
                  <Toggle value="ssh">{SSH_PROTOCOL_NAME}</Toggle>
                </ToggleGroup>
                <p id={`${formId}-mode-note`} className="mh-set-machine-help">
                  {savedBackendMode === "ssh"
                    ? gt`Uses this computer's SSH config, keys and agent, and connects through an SSH tunnel.`
                    : gt`Uses a pairing link made on the other machine.`}
                </p>
              </div>
            ) : null}
            <AnimatedHeight>
              {savedBackendMode === "ssh" ? renderSshFields() : renderRemoteFields()}
            </AnimatedHeight>
            {error ? (
              <p role="alert" className="mh-set-machine-problem">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button type="submit" form={formId} disabled={isAddingSavedBackend}>
            {isAddingSavedBackend ? gt`Adding…` : routeTarget ? gt`Add route` : gt`Add environment`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
