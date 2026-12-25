import { useAtomValue } from "@effect/atom-react";
import { providerAccountNotes } from "@t3tools/client-runtime/contract-labels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthInteraction,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { lazy, Suspense, useRef, useState } from "react";
import { CopyIcon } from "lucide-react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { isWebUrl } from "@t3tools/shared/url";
import { ensureLocalApi } from "../../localApi";
import { providerSetupGuide } from "../../onboarding/providerSetupGuide";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { ProviderMessage, ProviderMessageCommand } from "./ProviderStatusNotice";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { SignInStage } from "./AddProviderWizard";
import { BeforeSignInNote } from "./BeforeSignInNote";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { describeSignIn } from "./ProviderSetupSection.logic";
import { readProviderAuthCallbackMode } from "./providerSignInRouting";

const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
  problemShownAbove = false,
  presentation = "settings",
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
  /** The page already says why the provider is not ready and offers to check it again. */
  readonly problemShownAbove?: boolean;
  /** "wizard" frames loading and failures on their own, for a sign-in step of Add provider. */
  readonly presentation?: "settings" | "wizard";
}) {
  const m = useMessages();
  const gt = useGT();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(serverEnvironment.providerAuthState(target), useMessages());
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commands);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, commands);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, commands);
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const [methodId, setMethodId] = useState("");
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  // A problem belongs to the step it was about; once the sign-in moves on, its own state says more.
  const [failure, setFailure] = useState<{ step: string; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const auth = query.data;
  const interaction = auth?.interaction;
  const step = `${auth?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const error = failure?.step === step ? failure.text : null;
  const setError = (text: string | null, about = step) =>
    setFailure(text === null ? null : { step: about, text });
  const { active, hasAccount, signedIn } = describeSignIn(provider, auth);
  const isAgent = provider.driver === "acpRegistry";
  const needsExternalSetup =
    !active &&
    !hasAccount &&
    (isAgent ? auth?.methods?.length === 0 : provider.setup?.canAuthenticate === false);
  const discoveryProblem = isAgent && needsExternalSetup ? (auth?.message ?? null) : null;
  const isDiscovering =
    isAgent &&
    !active &&
    !hasAccount &&
    !query.error &&
    (auth?.methods === undefined || (discoveryProblem !== null && pending));
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const guide = providerSetupGuide(provider.driver);
  const signInApp = guide?.signInApp ?? null;
  const accountNotes = providerAccountNotes(provider.driver, m);
  // Another sign-in would only find the same account, so this one is changed where it lives.
  const managedElsewhere = hasAccount && !active ? accountNotes.managedElsewhere : null;
  // Another program on the server's computer has the sign-in, so there is nothing to answer here.
  const waitsForApp = signInApp !== null && auth?.phase === "waiting" && !interaction;
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? gt`Connecting…` : gt`Starting sign-in…`))
      : ((interaction ? null : auth?.message) ??
        (auth?.phase === "verifying"
          ? usesCredentials
            ? gt`Checking credentials and loading models…`
            : gt`Checking your account…`
          : interaction?.type === "terminal"
            ? gt`Complete sign-in in the terminal below.`
            : interaction?.type === "credentials"
              ? gt`Enter your credentials below.`
              : waitsForApp
                ? m(signInApp.waiting)
                : gt`Finish signing in in your browser.`))
    : signedIn
      ? gt`Signed in.`
      : hasAccount
        ? gt`The account was not changed.`
        : isDiscovering
          ? gt`Looking for ways to sign in…`
          : needsExternalSetup
            ? discoveryProblem === null
              ? gt`This provider signs in outside codeQomposer. Its docs say how.`
              : problemShownAbove
                ? gt`This agent could not say how to sign in. See the problem above.`
                : discoveryProblem
            : !provider.enabled
              ? gt`Turn this provider on to sign in.`
              : usesCredentials
                ? gt`Connect on ${{ environment: environmentLabel }} to load models.`
                : signInApp && provider.installed
                  ? m(signInApp.how)
                  : gt`Sign in on ${{ environment: environmentLabel }}.`;
  const statusMessage = auth?.phase === "failed" && discoveryProblem === null ? auth.message : null;
  const disabled = readOnly || pending || query.error !== null || isDiscovering;
  // An older server names no kind; Claude Code's remote sign-in ends on claude.ai's code page.
  const callbackIsCode =
    ((interaction?.type === "browser" ? interaction.callbackKind : undefined) ??
      (provider.driver === "claudeAgent" ? "code" : "url")) === "code";
  const values = draft.id === step ? draft.values : {};
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : auth?.authorizationUrl;

  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    let succeeded = false;
    try {
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt`Sign-in did not finish. Try again.`,
        );
      }
    } catch {
      setError(gt`Sign-in did not finish. Try again.`);
    }
    pendingRef.current = false;
    setPending(false);
    return succeeded;
  }

  const startSignIn = () =>
    start({
      environmentId,
      input: {
        instanceId,
        callbackMode: readProviderAuthCallbackMode(environmentId),
        ...(methodId && auth?.methods?.some((method) => method.id === methodId)
          ? { methodId }
          : {}),
      },
    });

  async function send(response: ProviderAuthResponse) {
    if (!auth?.flowId || !interaction) return false;
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
      }),
    );
  }

  async function openBrowser() {
    if (!url || readOnly) return;
    if (!isWebUrl(url)) {
      setError(gt`This sign-in link is not a web address, so it was not opened.`);
      return;
    }
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent && !window.desktopBridge ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }))) {
        pending?.close();
        return;
      }
      if (pending) pending.location.href = url;
      else await ensureLocalApi().shell.openExternal(url);
      setError(null);
    } catch {
      pending?.close();
      setError(gt`Could not open the sign-in page. Copy the link and open it in your browser.`);
    }
  }

  function updateDraft(name: string, value: string) {
    setDraft({ id: step, values: { ...values, [name]: value } });
  }

  const docsButton = provider.setup?.documentationUrl ? (
    <Button
      size="sm"
      variant="outline"
      render={<a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />}
    >
      <T>Open docs</T>
    </Button>
  ) : null;

  if (presentation === "wizard") {
    if (query.error && !auth) {
      return (
        <SignInStage tone="bad" title={gt`Couldn’t check sign-in`}>
          <p className="[overflow-wrap:anywhere]">{query.error}</p>
          <Button type="button" size="sm" variant="outline" onClick={query.refresh}>
            <T>Try again</T>
          </Button>
        </SignInStage>
      );
    }
    if (isDiscovering) {
      return <SignInStage tone="busy" title={gt`Looking for ways to sign in…`} />;
    }
    if (discoveryProblem !== null) {
      return (
        <SignInStage tone="bad" title={gt`Couldn’t find a way to sign in`}>
          <p className="wrap-anywhere">
            <ProviderMessage message={discoveryProblem} />
          </p>
          <ProviderMessageCommand message={discoveryProblem} />
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !canRefresh}
              onClick={() => void run(() => refresh(target))}
            >
              <T>Try again</T>
            </Button>
            {docsButton}
          </div>
          {error ? <p role="alert">{error}</p> : null}
        </SignInStage>
      );
    }
  }

  const row = (
    <SettingsRow
      id={`provider-instance-${instanceId}-sign-in`}
      title={gt`Sign-in`}
      description={
        signedIn && provider.auth.email?.trim() ? (
          <span>
            <T>
              Signed in as{" "}
              <RedactedSensitiveText
                key={provider.auth.email}
                value={provider.auth.email}
                ariaLabel={gt`Toggle account email visibility`}
                revealTooltip={gt`Click to reveal email`}
                hideTooltip={gt`Click to hide email`}
                className="max-w-full truncate"
              />
            </T>
          </span>
        ) : (
          <span role="status" className="wrap-anywhere">
            <ProviderMessage message={accountDescription} />
          </span>
        )
      }
      status={
        statusMessage || managedElsewhere || (guide?.beforeSignIn && !hasAccount && !active) ? (
          <>
            {statusMessage ? (
              <p role="status" className="[overflow-wrap:anywhere]">
                {statusMessage}
              </p>
            ) : null}
            {managedElsewhere ? <p>{managedElsewhere}</p> : null}
            {guide && !hasAccount && !active ? <BeforeSignInNote guide={guide} /> : null}
          </>
        ) : undefined
      }
      control={
        <>
          {!active && (auth?.methods?.length ?? 0) > 1 ? (
            <Select
              value={auth?.methods?.some((method) => method.id === methodId) ? methodId : ""}
              disabled={disabled}
              onValueChange={(value) => setMethodId(value ?? "")}
            >
              <SelectTrigger size="sm" aria-label={gt`Sign-in method`}>
                <SelectValue>
                  {auth?.methods?.find((method) => method.id === methodId)?.name ??
                    gt`Provider default`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">
                  <T>Provider default</T>
                </SelectItem>
                {auth?.methods?.map((method) => (
                  <SelectItem key={method.id} value={method.id}>
                    {method.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {url ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void openBrowser()}
              >
                <T>Open browser</T>
              </Button>
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={gt`Copy sign-in link`}
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={disabled}
                    onClick={() => {
                      // Copy during the click to retain clipboard activation; consent must still be
                      // recorded before use.
                      const copied = writeTextToClipboard(url, {
                        target: "Provider sign-in link",
                        unavailableMessage: msg(
                          "Clipboard API is unavailable while copying Provider sign-in link.",
                        ),
                        failureMessage: msg(
                          "Failed to copy Provider sign-in link to the clipboard.",
                        ),
                      });
                      void (async () => {
                        await copied;
                        if (interaction?.type === "browser" && interaction.requiresConsent)
                          await send({ type: "browser", action: "accept" });
                      })().catch(() =>
                        setError(gt`Could not copy the sign-in link. Use Open browser instead.`),
                      );
                    }}
                  >
                    <CopyIcon />
                  </Button>
                }
                label={<T>Copy sign-in link</T>}
              />
            </>
          ) : null}
          <>
            {discoveryProblem !== null && !problemShownAbove ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !canRefresh}
                onClick={() => void run(() => refresh(target))}
              >
                <T>Try again</T>
              </Button>
            ) : null}
            {waitsForApp && auth.flowId ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  const flowId = auth.flowId!;
                  // A sign-in that still runs would only be returned by a new start.
                  void run(async () => {
                    const stopped = await cancel({ environmentId, input: { instanceId, flowId } });
                    return stopped._tag === "Success" ? startSignIn() : stopped;
                  });
                }}
              >
                {gt`Open ${{ app: signInApp.name }} again`}
              </Button>
            ) : null}
            {needsExternalSetup && docsButton ? (
              docsButton
            ) : active && auth?.flowId ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`Cancel sign-in`}
                disabled={disabled}
                onClick={() => {
                  // Typing still queued for this sign-in must not reach it after Cancel.
                  terminalQueue.current = [];
                  void run(() =>
                    cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                  );
                }}
              >
                <T>Cancel</T>
              </Button>
            ) : !active &&
              !needsExternalSetup &&
              managedElsewhere === null &&
              provider.setup?.canAuthenticate !== false ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !provider.enabled || !provider.installed || !auth}
                onClick={() => void run(startSignIn)}
              >
                {hasAccount
                  ? gt`Change account`
                  : auth?.phase === "failed" || auth?.phase === "cancelled"
                    ? usesCredentials
                      ? gt`Retry connection`
                      : gt`Retry sign-in`
                    : usesCredentials
                      ? gt`Connect`
                      : gt`Sign in`}
              </Button>
            ) : null}
            {!active &&
            hasAccount &&
            (provider.auth.canLogout ?? provider.setup?.canAuthenticate) ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || !auth}
                onClick={() => {
                  const question = gt`Sign out of ${{ provider: provider.displayName ?? provider.driver }} on ${{ environment: environmentLabel }}? Conversations running on this sign-in stop. Nothing you wrote is lost.`;
                  void ensureLocalApi()
                    .dialogs.confirm(
                      accountNotes.signOut ? `${question} ${accountNotes.signOut}` : question,
                    )
                    .then((confirmed) => {
                      if (confirmed) void run(() => logout(target));
                    });
                }}
              >
                <T>Sign out</T>
              </Button>
            ) : null}
          </>
        </>
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "deviceCode" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ||
      (discoveryProblem !== null && !problemShownAbove) ||
      error ||
      query.error ? (
        <div className="mh-set-agent-signin">
          {discoveryProblem !== null && !problemShownAbove ? (
            <ProviderMessageCommand message={discoveryProblem} />
          ) : null}
          {interaction?.type === "deviceCode" ? (
            <p>
              <T>
                Enter code{" "}
                <code className="select-all">
                  <Var>{interaction.userCode}</Var>
                </code>{" "}
                in your browser.
              </T>
            </p>
          ) : null}
          {interaction?.type === "terminal" ? (
            <div>
              <Suspense
                fallback={
                  <p className="flex items-center gap-2">
                    <Spinner size="sm" aria-hidden />
                    <T>Loading sign-in terminal…</T>
                  </p>
                }
              >
                <ProviderAuthTerminal
                  key={`${auth?.flowId}:${interaction.id}`}
                  output={interaction.output}
                  outputOffset={interaction.outputOffset}
                  onResponse={(response) => {
                    if (readOnly || !auth?.flowId) return;
                    for (
                      let offset = 0;
                      offset < Math.max(1, response.data.length);
                      offset += 4_096
                    ) {
                      terminalQueue.current.push({
                        instanceId,
                        flowId: auth.flowId,
                        interactionId: interaction.id,
                        response: {
                          ...response,
                          data: response.data.slice(offset, offset + 4_096),
                        },
                      });
                    }
                    if (terminalSending.current) return;
                    terminalSending.current = true;
                    void (async () => {
                      while (terminalQueue.current.length > 0) {
                        const input = terminalQueue.current.shift()!;
                        const result = await respond({ environmentId, input });
                        if (result._tag !== "Success") {
                          terminalQueue.current = [];
                          if (!isAtomCommandInterrupted(result))
                            setError(
                              gt`The sign-in terminal has closed. Cancel and sign in again.`,
                              `${input.flowId}:${input.interactionId}`,
                            );
                          break;
                        }
                      }
                    })()
                      .catch(() => {
                        terminalQueue.current = [];
                        setError(
                          gt`What you typed did not reach the sign-in terminal. Type it again.`,
                        );
                      })
                      .finally(() => {
                        terminalSending.current = false;
                      });
                  }}
                />
              </Suspense>
            </div>
          ) : null}
          {interaction?.type === "credentials" ? (
            <ProviderAuthCredentialsForm
              key={step}
              fields={interaction.fields}
              disabled={disabled}
              onSubmit={(credentials) => send({ type: "credentials", values: credentials })}
            />
          ) : null}
          {url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction) ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!auth?.flowId || !values.callback?.trim()) return;
                void run(() =>
                  complete({
                    environmentId,
                    input: { instanceId, flowId: auth.flowId!, callbackUrl: values.callback! },
                  }),
                ).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label htmlFor={`provider-callback-${instanceId}`}>
                <b>{callbackIsCode ? gt`Code from the last page` : gt`Address of the last page`}</b>
                <span id={`provider-callback-${instanceId}-help`}>
                  {callbackIsCode
                    ? gt`Paste the code that page shows.`
                    : gt`Only if that page does not load in your browser. Paste all of its address.`}
                </span>
                <Input
                  size="sm"
                  id={`provider-callback-${instanceId}`}
                  aria-describedby={`provider-callback-${instanceId}-help`}
                  type={callbackIsCode ? "password" : "url"}
                  autoComplete="off"
                  value={values.callback ?? ""}
                  disabled={disabled}
                  maxLength={16_384}
                  onChange={(event) => updateDraft("callback", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={disabled || !values.callback?.trim()}
              >
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
          {error || query.error ? (
            <p role="alert" className="mh-set-agent-problem">
              {error ?? query.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </SettingsRow>
  );
  if (presentation !== "wizard") return row;
  return (
    <div
      className="s2-b02-card"
      data-tone={signedIn ? "good" : auth?.phase === "failed" ? "bad" : undefined}
    >
      <SettingsGroup variant="plain">{row}</SettingsGroup>
    </div>
  );
}

type CredentialsInteraction = Extract<ProviderAuthInteraction, { type: "credentials" }>;

/**
 * The fields a provider asks for to sign in, such as an API key. Place it in an
 * `mh-set-agent-signin` block, which owns its look. Mount it with a key per
 * interaction so a new request starts empty. `onSubmit` resolves true once the provider took
 * the values, which clears the form.
 */
export function ProviderAuthCredentialsForm({
  fields,
  disabled,
  submitLabel,
  onSubmit,
}: {
  readonly fields: CredentialsInteraction["fields"];
  readonly disabled: boolean;
  // Defaults to Connect.
  readonly submitLabel?: string;
  readonly onSubmit: (values: Record<string, string>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(values).then((sent) => {
          if (sent) setValues({});
        });
      }}
    >
      {fields.map((field) => (
        <label key={field.name}>
          <b>{field.label}</b>
          <Input
            size="sm"
            type={field.secret ? "password" : "text"}
            autoComplete="off"
            value={values[field.name] ?? ""}
            disabled={disabled}
            maxLength={16_384}
            onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
          />
        </label>
      ))}
      <Button type="submit" size="sm" variant="outline" disabled={disabled}>
        {submitLabel ?? <T>Connect</T>}
      </Button>
    </form>
  );
}
