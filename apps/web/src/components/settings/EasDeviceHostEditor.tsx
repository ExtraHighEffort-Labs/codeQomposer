import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import { type M, msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useId, useRef, useState } from "react";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import {
  isSecretReference,
  type DeviceEasAccount,
  type EasDeviceHostConfig,
  type EnvironmentId,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { XIcon } from "lucide-react";

import { deviceEasAccountCheck, deviceEnvironment } from "../../state/device";
import { useAtomCommand } from "../../state/use-atom-command";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { parseEasDeviceHostDraft } from "./easDeviceHostsSettings.logic";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import {
  focusDialogField,
  SettingsDialogField,
  SettingsDialogMore,
  useFieldChecks,
} from "./SettingsDialogField";

const FROM_THREAD_PROJECT = "thread-project";

type EasLimit = "maxConcurrentSessions" | "maxSessionMinutes" | "idleMinutes";
type EasField = "label" | EasLimit;
const LIMITS: Record<EasLimit, number> = {
  maxConcurrentSessions: 20,
  maxSessionMinutes: 115,
  idleMinutes: 60,
};
const EAS_FIELDS: readonly EasField[] = [
  "label",
  "maxConcurrentSessions",
  "maxSessionMinutes",
  "idleMinutes",
];

const SIGNED_IN_MESSAGES: Record<
  DeviceEasAccount["credentialSource"],
  (values: { account: string }) => string | Msg
> = {
  settings: ({ account }: { account: string }) =>
    msg`Signed in as ${{ account }} with the access token saved here.`,
  env: ({ account }: { account: string }) =>
    msg`Signed in as ${{ account }} with EXPO_TOKEN on the server.`,
  "eas-login": ({ account }: { account: string }) =>
    msg`Signed in as ${{ account }} with the server's eas login.`,
};

const failureMessage = (cause: Cause.Cause<unknown>, m: M) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error);
};

type AccountCheck =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "signed-in"; account: DeviceEasAccount }
  | { status: "failed"; error: string };

export function EasDeviceHostEditor(props: {
  environmentId: EnvironmentId;
  host: EasDeviceHostConfig;
  isNew: boolean;
  /** Another client or an agent removed the host being edited, and saving would add it back. */
  removed: boolean;
  busy: boolean;
  onSave: (host: EasDeviceHostConfig) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const check = useAtomCommand(deviceEnvironment.easAccount, { reportFailure: false });
  const [draft, setDraft] = useState(props.host);
  const tokenId = useId();
  const secretSources = useSecretSources(props.environmentId);
  const [tokenValid, setTokenValid] = useState(true);
  const [tokenAsked, setTokenAsked] = useState(false);
  const [tokenInputKey, setTokenInputKey] = useState(0);
  // A saved token arrives redacted; only a replacement or a clear changes it.
  const [token, setToken] = useState<
    { kind: "saved" } | { kind: "new"; value: SettingsSecretValue } | { kind: "cleared" }
  >(props.host.accessToken ? { kind: "saved" } : { kind: "cleared" });
  // Checking on open names the saved project and shows a rejected credential
  // before anything is changed. A manual check or a token edit replaces it.
  const openCheck = useAtomValue(
    deviceEasAccountCheck({
      environmentId: props.environmentId,
      input: props.host.accessToken
        ? props.isNew
          ? {}
          : { hostId: props.host.id }
        : { accessToken: "" },
    }),
  );
  const [checked, setAccount] = useState<AccountCheck | null>(null);
  const account: AccountCheck =
    checked ??
    (openCheck._tag === "Initial" || openCheck.waiting
      ? { status: "checking" }
      : openCheck._tag === "Success"
        ? { status: "signed-in", account: openCheck.value }
        : { status: "failed", error: failureMessage(openCheck.cause, m) });
  const next: EasDeviceHostConfig = {
    ...draft,
    label: draft.label.trim(),
    accessToken:
      token.kind === "saved" ? props.host.accessToken : token.kind === "new" ? token.value : "",
  };
  const valid = tokenValid && Option.isSome(parseEasDeviceHostDraft(next));
  const fields = useFieldChecks<EasField>();
  const inRange = (field: EasLimit) =>
    Number.isInteger(draft[field]) && draft[field] >= 1 && draft[field] <= LIMITS[field];
  const rangeProblem = (field: EasLimit) =>
    inRange(field) ? null : gt`Use a whole number from ${{ min: 1 }} to ${{ max: LIMITS[field] }}.`;
  const problems: Record<EasField, string | null> = {
    label: draft.label.trim() ? null : gt`Enter a name.`,
    maxConcurrentSessions: rangeProblem("maxConcurrentSessions"),
    maxSessionMinutes: rangeProblem("maxSessionMinutes"),
    idleMinutes:
      rangeProblem("idleMinutes") ??
      (inRange("maxSessionMinutes") && draft.idleMinutes >= draft.maxSessionMinutes
        ? gt`Idle minutes must be smaller than session minutes.`
        : null),
  };
  const shown = (field: EasField) => (fields.judged(field) ? problems[field] : null);
  const apps = account.status === "signed-in" ? account.account.apps : [];

  // A check answers for the credential it was asked about: a later check or a
  // token edit makes an earlier answer stale.
  const latestCheck = useRef(0);
  const resetAccount = () => {
    latestCheck.current++;
    setAccount({ status: "idle" });
  };
  const requestCheck = async () => {
    const run = ++latestCheck.current;
    const result = await check({
      environmentId: props.environmentId,
      input: {
        ...(token.kind === "saved" && !props.isNew ? { hostId: props.host.id } : {}),
        // A cleared token is sent as empty, so the check does not fall back to
        // the saved one that Save is about to drop.
        ...(token.kind === "new"
          ? { accessToken: token.value }
          : token.kind === "cleared"
            ? { accessToken: "" }
            : {}),
      },
    });
    if (run !== latestCheck.current) return;
    setAccount(
      result._tag === "Success"
        ? { status: "signed-in", account: result.value }
        : { status: "failed", error: failureMessage(result.cause, m) },
    );
  };
  /** Shows what the token still needs and takes the keyboard there. */
  const askForToken = () => {
    setTokenAsked(true);
    document.getElementById(tokenId)?.focus();
  };
  const checkAccount = () => {
    if (!tokenValid) {
      askForToken();
      return;
    }
    setAccount({ status: "checking" });
    void requestCheck();
  };

  const limit = (field: EasLimit, label: string) => (
    <SettingsDialogField label={label} error={shown(field)}>
      {(control) => (
        <Input
          {...control}
          name={field}
          className="max-w-32"
          type="number"
          min={1}
          max={LIMITS[field]}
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
            if (props.busy || props.removed) return;
            fields.judgeAll(EAS_FIELDS);
            const bad = EAS_FIELDS.find((name) => problems[name] !== null);
            if (bad) focusDialogField(event.currentTarget, bad);
            else if (!tokenValid) askForToken();
            else if (valid) props.onSave(next);
          }}
        >
          <DialogHeader>
            <DialogTitle>{props.isNew ? gt`Add Expo host` : gt`Edit Expo host`}</DialogTitle>
            <DialogDescription>
              <T>The environment's server signs in to Expo and starts the sessions.</T>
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
              <div className="mh-set-browser-field">
                <label htmlFor={tokenId}>
                  <T>Expo access token</T>
                </label>
                <div className="mh-set-browser-inline">
                  <SecretSourceInput
                    key={tokenInputKey}
                    id={tokenId}
                    aria-label={gt`Expo access token`}
                    className="min-w-0 flex-1"
                    configured={
                      token.kind === "saved" && typeof props.host.accessToken === "string"
                    }
                    value={
                      token.kind === "new"
                        ? token.value
                        : token.kind === "saved" && isSecretReference(props.host.accessToken)
                          ? props.host.accessToken
                          : ""
                    }
                    sources={secretSources}
                    environmentId={props.environmentId}
                    requireReference={tokenAsked}
                    onValidityChange={(valid) => {
                      setTokenValid(valid);
                      resetAccount();
                    }}
                    onSecretChange={(secret) => {
                      setToken(secret ? { kind: "new", value: secret } : { kind: "cleared" });
                      resetAccount();
                    }}
                    disabled={props.busy}
                    placeholder={gt`Optional`}
                    onChange={(event) => {
                      const value = event.target.value;
                      // Emptying the field is not clearing the saved token; the
                      // Clear button is, so a saved token comes back here.
                      setToken(
                        value
                          ? { kind: "new", value }
                          : props.host.accessToken
                            ? { kind: "saved" }
                            : { kind: "cleared" },
                      );
                      resetAccount();
                    }}
                  />
                  {token.kind !== "cleared" ? (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-destructive"
                      aria-label={gt`Clear access token`}
                      onClick={() => {
                        setToken({ kind: "cleared" });
                        setTokenValid(true);
                        setTokenInputKey((key) => key + 1);
                        resetAccount();
                      }}
                    >
                      <XIcon />
                    </Button>
                  ) : null}
                </div>
                <p className="mh-set-browser-help">
                  <T>Without a token here the server uses EXPO_TOKEN, then its eas login.</T>
                </p>
              </div>
              <div className="mh-set-browser-check">
                <div className="mh-set-browser-check-head">
                  <p
                    role="status"
                    // Opening an unfinished host is not a failure; a check asked for is.
                    data-tone={checked?.status === "failed" ? "bad" : undefined}
                  >
                    {account.status === "signed-in"
                      ? m(
                          SIGNED_IN_MESSAGES[account.account.credentialSource]({
                            account: account.account.signedInAs,
                          }),
                        )
                      : account.status === "failed"
                        ? account.error
                        : account.status === "checking"
                          ? gt`Checking the Expo account…`
                          : gt`Check the Expo account before choosing a project.`}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={props.busy || account.status === "checking"}
                    onClick={checkAccount}
                  >
                    {account.status === "checking" ? <Spinner size="xs" /> : null}{" "}
                    <T>Check account</T>
                  </Button>
                </div>
              </div>
              <SettingsDialogField
                label={gt`Expo project`}
                help={
                  <T>
                    Sessions bill the project's Expo account. "From the conversation's project"
                    reads extra.eas.projectId from that project's app config.
                  </T>
                }
              >
                {(control) => (
                  <Select
                    value={draft.appId ?? FROM_THREAD_PROJECT}
                    disabled={props.busy}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setDraft((current) => {
                        const { appId: _, ...rest } = current;
                        return value === FROM_THREAD_PROJECT ? rest : { ...rest, appId: value };
                      });
                    }}
                  >
                    <SelectTrigger {...control} aria-label={gt`Expo project`}>
                      <SelectValue>
                        {(value: string) =>
                          value === FROM_THREAD_PROJECT
                            ? gt`From the conversation's project`
                            : (apps.find((app) => app.id === value)?.fullName ?? value)
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={FROM_THREAD_PROJECT}>
                        <T>From the conversation's project</T>
                      </SelectItem>
                      {draft.appId && !apps.some((app) => app.id === draft.appId) ? (
                        <SelectItem value={draft.appId}>{draft.appId}</SelectItem>
                      ) : null}
                      {apps.map((app) => (
                        <SelectItem key={app.id} value={app.id}>
                          {app.fullName}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
              </SettingsDialogField>
              <SettingsDialogMore title={<T>Session limits</T>} open={!props.isNew || undefined}>
                <p>
                  <T>
                    Expo Simulators needs a paid Expo account. A session runs for up to 115 minutes
                    and stops early once it has been idle for the idle minutes.
                  </T>
                </p>
                {limit("maxConcurrentSessions", gt`Sessions at once`)}
                {limit("maxSessionMinutes", gt`Session minutes`)}
                {limit("idleMinutes", gt`Idle minutes`)}
              </SettingsDialogMore>
              {props.isNew ? null : (
                <p className="mh-set-browser-help">
                  <T>Saving restarts this host and stops its running sessions.</T>
                </p>
              )}
              {props.removed ? (
                <p role="alert" className="mh-set-browser-error">
                  <T>This device host no longer exists.</T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={props.busy} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={props.busy || props.removed}>
              {props.busy ? <Spinner size="xs" /> : null} <T>Save host</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
