import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";
import {
  isSecretReference,
  type EnvironmentId,
  type SettingsSecretValue,
  type SimlockDeviceHostConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { XIcon } from "lucide-react";
import { type M, T, useGT, useMessages } from "gt-react";

import { deviceSimlockIdentityCheck } from "../../state/device";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import {
  focusDialogField,
  SettingsDialogField,
  SettingsDialogMore,
  useFieldChecks,
} from "./SettingsDialogField";
import {
  planSimlockDeviceHostSave,
  simlockDeviceHostProblem,
  type SimlockHostEnvironment,
  type SimlockTokenEntry,
} from "./simlockDeviceHostsSettings.logic";

const failureMessage = (cause: Cause.Cause<unknown>, m: M) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error);
};

type SimlockLimit = "maxLeases" | "maxLeaseMinutes";
type SimlockField = "label" | "gatewayUrl" | SimlockLimit;
const LIMITS: Record<SimlockLimit, readonly [min: number, max: number]> = {
  maxLeases: [1, 20],
  maxLeaseMinutes: [5, 240],
};
const SIMLOCK_FIELDS: readonly SimlockField[] = [
  "label",
  "gatewayUrl",
  "maxLeases",
  "maxLeaseMinutes",
];

/** The gateway each environment's own agent-device points at, if any. */
const machineGatewaysAtom = environmentAtomList("web-simlock-machine-gateways", (environmentId) =>
  deviceSimlockIdentityCheck({ environmentId, input: {} }),
);

const NO_CHECK = Atom.make(AsyncResult.initial()).pipe(Atom.withLabel("simlock-identity:none"));

/** Shared fields once, then one agent token per environment: Simlock counts leases per token. */
export function SimlockDeviceHostEditor(props: {
  host: SimlockDeviceHostConfig;
  isNew: boolean;
  environments: ReadonlyArray<SimlockHostEnvironment>;
  busy: boolean;
  onSave: (
    host: SimlockDeviceHostConfig,
    tokens: ReadonlyMap<EnvironmentId, SimlockTokenEntry>,
  ) => void;
  onClose: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [draft, setDraft] = useState(props.host);
  const [urlEdited, setUrlEdited] = useState(false);
  const machineGateways = useAtomValue(
    machineGatewaysAtom(
      environmentIdsKey(
        props.isNew ? props.environments.map((environment) => environment.environmentId) : [],
      ),
    ),
  );
  // A new host starts at the gateway an environment's agent-device already uses.
  const detectedUrl = machineGateways
    .map((result) => Option.getOrUndefined(AsyncResult.value(result))?.gatewayUrl)
    .find(Boolean);
  const gatewayUrl = urlEdited || draft.gatewayUrl ? draft.gatewayUrl : (detectedUrl ?? "");
  const savedValue = (environment: SimlockHostEnvironment) =>
    environment.hosts.find((host) => host.id === props.host.id)?.agentToken ?? "";
  const savedToken = (environment: SimlockHostEnvironment) => savedValue(environment) !== "";
  const [tokens, setTokens] = useState<ReadonlyMap<EnvironmentId, SimlockTokenEntry>>(
    () =>
      new Map(
        props.environments.map((environment) => [
          environment.environmentId,
          savedToken(environment) ? { kind: "saved" } : { kind: "cleared" },
        ]),
      ),
  );
  const next: SimlockDeviceHostConfig = {
    ...draft,
    label: draft.label.trim(),
    gatewayUrl: gatewayUrl.trim(),
  };
  const checkUrl = simlockDeviceHostProblem(next, messages) === null ? next.gatewayUrl : null;
  // Environments whose token field holds a secret reference that cannot be saved yet.
  const [invalidTokens, setInvalidTokens] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [triedToSave, setTriedToSave] = useState(false);
  const tokenIds = useId();
  const tokenId = (environmentId: EnvironmentId) => `${tokenIds}-${environmentId}`;
  const plan = planSimlockDeviceHostSave(props.environments, next, tokens, messages);
  const ready = !("problem" in plan) && invalidTokens.size === 0;
  const several = props.environments.length > 1;
  const fields = useFieldChecks<SimlockField>();
  const rangeProblem = (field: SimlockLimit) => {
    const [min, max] = LIMITS[field];
    return Number.isInteger(draft[field]) && draft[field] >= min && draft[field] <= max
      ? null
      : gt`Use a whole number from ${{ min }} to ${{ max }}.`;
  };
  const problems: Record<SimlockField, string | null> = {
    label: next.label ? null : gt`Enter a name.`,
    gatewayUrl: simlockDeviceHostProblem(
      { ...next, label: "host", maxLeases: 1, maxLeaseMinutes: 60 },
      messages,
    ),
    maxLeases: rangeProblem("maxLeases"),
    maxLeaseMinutes: rangeProblem("maxLeaseMinutes"),
  };
  const shown = (field: SimlockField) => (fields.judged(field) ? problems[field] : null);

  const limit = (field: SimlockLimit, label: string) => (
    <SettingsDialogField label={label} error={shown(field)}>
      {(control) => (
        <Input
          {...control}
          name={field}
          className="max-w-32"
          type="number"
          min={LIMITS[field][0]}
          max={LIMITS[field][1]}
          value={Number.isNaN(draft[field]) ? "" : draft[field]}
          disabled={props.busy}
          onBlur={() => fields.left(field)}
          onChange={(event) => {
            const value = event.target.valueAsNumber;
            fields.edited(field);
            setDraft((current) => ({ ...current, [field]: value }));
          }}
        />
      )}
    </SettingsDialogField>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.busy) props.onClose();
      }}
    >
      <DialogPopup showCloseButton={!props.busy}>
        <form
          noValidate
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (props.busy) return;
            fields.judgeAll(SIMLOCK_FIELDS);
            setTriedToSave(true);
            const bad = SIMLOCK_FIELDS.find((name) => problems[name] !== null);
            const badToken = props.environments.find(({ environmentId }) =>
              invalidTokens.has(environmentId),
            );
            if (bad) focusDialogField(event.currentTarget, bad);
            else if (badToken) document.getElementById(tokenId(badToken.environmentId))?.focus();
            else if (ready) props.onSave(next, tokens);
          }}
        >
          <DialogHeader>
            <DialogTitle>{props.isNew ? gt`Add Simlock host` : gt`Edit Simlock host`}</DialogTitle>
            <DialogDescription>
              {several
                ? gt`Each selected environment's server leases devices from your Simlock gateway with its own agent token, and releases them when they close.`
                : gt`The environment's server leases devices from your Simlock gateway and releases them when they close.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="mh-set-browser-form">
              <SettingsDialogField label={gt`Name`} error={shown("label")}>
                {(control) => (
                  <Input
                    {...control}
                    name="label"
                    autoFocus
                    required
                    value={draft.label}
                    disabled={props.busy}
                    onBlur={() => fields.left("label")}
                    onChange={(event) => {
                      const label = event.target.value;
                      fields.edited("label");
                      setDraft((current) => ({ ...current, label }));
                    }}
                  />
                )}
              </SettingsDialogField>
              <SettingsDialogField label={gt`Gateway URL`} error={shown("gatewayUrl")}>
                {(control) => (
                  <Input
                    {...control}
                    name="gatewayUrl"
                    required
                    type="url"
                    placeholder="https://gateway.example.ts.net:4700"
                    value={gatewayUrl}
                    disabled={props.busy}
                    onBlur={() => fields.left("gatewayUrl")}
                    onChange={(event) => {
                      const gatewayUrl = event.target.value;
                      fields.edited("gatewayUrl");
                      setUrlEdited(true);
                      setDraft((current) => ({ ...current, gatewayUrl }));
                    }}
                  />
                )}
              </SettingsDialogField>
              {props.environments.map((environment) => (
                <SimlockTokenField
                  key={environment.environmentId}
                  id={tokenId(environment.environmentId)}
                  environmentId={environment.environmentId}
                  requireReference={triedToSave}
                  hostId={props.isNew ? null : props.host.id}
                  gatewayUrl={checkUrl}
                  label={
                    several ? gt`Agent token on ${{ label: environment.label }}` : gt`Agent token`
                  }
                  token={tokens.get(environment.environmentId) ?? { kind: "cleared" }}
                  saved={savedValue(environment)}
                  busy={props.busy}
                  onChange={(token) =>
                    setTokens((current) => new Map(current).set(environment.environmentId, token))
                  }
                  onValidityChange={(valid) =>
                    setInvalidTokens((current) => {
                      const nextInvalid = new Set(current);
                      if (valid) nextInvalid.delete(environment.environmentId);
                      else nextInvalid.add(environment.environmentId);
                      return nextInvalid;
                    })
                  }
                />
              ))}
              <p className="mh-set-browser-help">
                {several ? (
                  <T>
                    An agent token leases, drives, and streams devices. Create one per environment
                    with <code>simlock --gateway token create --role agent</code>, or leave it blank
                    to add it later. A blank token uses the machine's{" "}
                    <code>AGENT_DEVICE_DAEMON_AUTH_TOKEN</code> when its{" "}
                    <code>AGENT_DEVICE_DAEMON_BASE_URL</code> is this gateway.
                  </T>
                ) : (
                  <T>
                    An agent token leases, drives, and streams devices. Create one with{" "}
                    <code>simlock --gateway token create --role agent</code>, or leave it blank to
                    add it later. A blank token uses the machine's{" "}
                    <code>AGENT_DEVICE_DAEMON_AUTH_TOKEN</code> when its{" "}
                    <code>AGENT_DEVICE_DAEMON_BASE_URL</code> is this gateway.
                  </T>
                )}
              </p>
              <SettingsDialogMore title={<T>Lease limits</T>} open={!props.isNew || undefined}>
                <p>
                  <T>A lease ends after the lease minutes even while in use.</T>
                </p>
                {limit("maxLeases", gt`Devices at once`)}
                {limit("maxLeaseMinutes", gt`Lease minutes`)}
              </SettingsDialogMore>
              {props.isNew ? null : (
                <p className="mh-set-browser-help">
                  <T>Saving restarts this host, which releases its devices.</T>
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={props.busy} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={props.busy}>
              {props.busy ? <Spinner size="xs" /> : null} <T>Save host</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function SimlockTokenField(props: {
  id: string;
  environmentId: EnvironmentId;
  requireReference: boolean;
  hostId: string | null;
  gatewayUrl: string | null;
  label: string;
  token: SimlockTokenEntry;
  /** This environment's saved token: redacted when a literal, shown when a secret reference. */
  saved: SettingsSecretValue;
  busy: boolean;
  onChange: (token: SimlockTokenEntry) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const sources = useSecretSources(props.environmentId);
  const [inputKey, setInputKey] = useState(0);
  // Emptying the field or leaving a reference returns to a saved literal, never to a saved reference.
  const savedLiteral = typeof props.saved === "string" && props.saved !== "";
  const entered =
    props.token.kind !== "new"
      ? ""
      : typeof props.token.value === "string"
        ? props.token.value.trim()
        : props.token.value;
  // A cleared field asks about the machine's own token, which a blank one falls back to.
  const check = useAtomValue(
    props.gatewayUrl === null
      ? NO_CHECK
      : deviceSimlockIdentityCheck({
          environmentId: props.environmentId,
          input: {
            gatewayUrl: props.gatewayUrl,
            ...(entered
              ? { agentToken: entered }
              : props.token.kind === "saved" && props.hostId !== null
                ? { hostId: props.hostId }
                : {}),
          },
        }),
  );
  const identity = AsyncResult.isSuccess(check) ? check.value : null;
  const status =
    props.gatewayUrl === null ? null : check._tag === "Initial" || check.waiting ? (
      <T>Checking…</T>
    ) : identity ? (
      <>
        {identity.tokenSource === "env"
          ? gt`Using this machine's agent-device token (${{ signedInAs: identity.signedInAs }}).`
          : gt`Accepted as ${{ signedInAs: identity.signedInAs }}.`}
      </>
    ) : AsyncResult.isFailure(check) ? (
      failureMessage(check.cause, m)
    ) : null;
  const rejected = AsyncResult.isFailure(check) && !check.waiting && props.token.kind !== "cleared";
  return (
    <div className="mh-set-browser-field">
      <label htmlFor={props.id}>{props.label}</label>
      <div className="mh-set-browser-inline">
        <SecretSourceInput
          key={inputKey}
          id={props.id}
          requireReference={props.requireReference}
          aria-label={props.label}
          environmentId={props.environmentId}
          className="min-w-0 flex-1"
          configured={props.token.kind === "saved" && typeof props.saved === "string"}
          value={
            props.token.kind === "new"
              ? props.token.value
              : props.token.kind === "saved" && isSecretReference(props.saved)
                ? props.saved
                : ""
          }
          sources={sources}
          onValidityChange={props.onValidityChange}
          onSecretChange={(secret) =>
            props.onChange(
              secret
                ? { kind: "new", value: secret }
                : savedLiteral
                  ? { kind: "saved" }
                  : { kind: "cleared" },
            )
          }
          disabled={props.busy}
          onChange={(event) => {
            const value = event.target.value;
            // Emptying the field is not clearing the saved token; the Clear button is.
            props.onChange(
              value
                ? { kind: "new", value }
                : savedLiteral
                  ? { kind: "saved" }
                  : { kind: "cleared" },
            );
          }}
        />
        {props.token.kind !== "cleared" ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-destructive"
            aria-label={gt`Clear agent token`}
            disabled={props.busy}
            onClick={() => {
              props.onChange({ kind: "cleared" });
              props.onValidityChange(true);
              setInputKey((key) => key + 1);
            }}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
      {status ? (
        <p role="status" className={rejected ? "mh-set-browser-error" : "mh-set-browser-help"}>
          {status}
        </p>
      ) : null}
    </div>
  );
}
