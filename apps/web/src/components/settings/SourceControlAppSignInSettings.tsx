import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId, SourceControlSignInPrompt } from "@t3tools/contracts";
import {
  readHostCredentialSettings,
  type SourceControlAppSignIn,
  type SourceControlDefinition,
} from "@t3tools/client-runtime/source-control-clients";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { type M, msg, T, useGT, Var, useMessages } from "gt-react";
import { CheckIcon, ExternalLinkIcon, CopyIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { T3AppIcon } from "~/components/T3AppIcon";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { RedactedSensitiveText } from "./RedactedSensitiveText";

type SignInState =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: SourceControlSignInPrompt }
  | { readonly status: "failed"; readonly message: string };

const failureMessage = (cause: Cause.Cause<unknown>, m: M) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error);
};

function ExternalLink(props: { readonly href: string; readonly children: ReactNode }) {
  return (
    <InlineButton render={<a href={props.href} target="_blank" rel="noreferrer noopener" />}>
      {props.children}
      <ExternalLinkIcon aria-hidden className="size-3" />
    </InlineButton>
  );
}

export function SourceControlAppSignInSettings({
  environmentId,
  definition,
  appSignIn,
  account,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly definition: SourceControlDefinition;
  readonly appSignIn: SourceControlAppSignIn;
  /** The login discovery reports, which is the signed-in account when no token overrides it. */
  readonly account: string | null;
  readonly onChanged: () => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const headingId = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const expiryTime = (expiresAt: number) =>
    formatShortTimestamp(new Date(expiresAt).toISOString(), timestampFormat);
  const host = appSignIn.hosts[0] ?? "";
  const { signIns, tokens } = useEnvironmentSettings(environmentId, (settings) =>
    readHostCredentialSettings(settings, definition.kind),
  );
  const signedIn = (signIns[host] ?? "").length > 0;
  const token = tokens[host];
  // A token read from a secret provider overrides the sign-in like a saved one.
  const tokenOverrides = typeof token === "string" ? token.length > 0 : token !== undefined;
  const canSignIn = useAtomValue(
    sourceControlEnvironment.startSignIn.permissionAtom(environmentId),
  );
  const start = useAtomCommand(sourceControlEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(sourceControlEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(sourceControlEnvironment.cancelSignIn, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `sign out of ${appSignIn.appName}`,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying sign-in code."),
      failureMessage: msg("Failed to copy sign-in code to the clipboard."),
    },
  });
  const [state, setState] = useState<SignInState>({ status: "idle" });
  const [signOutFailed, setSignOutFailed] = useState(false);

  const signIn = async () => {
    setState({ status: "starting" });
    const input = { provider: definition.kind, host };
    const started = await start({ environmentId, input });
    if (started._tag !== "Success") {
      setState({ status: "failed", message: failureMessage(started.cause, m) });
      return;
    }
    const prompt = started.value;
    setState({ status: "waiting", prompt });
    const finished = await wait({ environmentId, input });
    // A newer attempt, a cancel, or a sign-out owns the state by now.
    setState((current) => {
      if (current.status !== "waiting" || current.prompt !== prompt) return current;
      return finished._tag === "Success"
        ? { status: "idle" }
        : { status: "failed", message: failureMessage(finished.cause, m) };
    });
    if (finished._tag === "Success") onChanged();
  };

  const signOut = async () => {
    setState({ status: "idle" });
    setSignOutFailed(false);
    const result = await updateSettings({
      environmentId,
      // Send the whole map; other hosts' redaction markers preserve their sessions.
      input: {
        patch: {
          sourceControlHosts: { [definition.kind]: { signIns: { ...signIns, [host]: "" } } },
        },
      },
    });
    if (result._tag === "Success") onChanged();
    else setSignOutFailed(true);
  };

  const waiting = !signedIn && state.status === "waiting" ? state.prompt : null;

  let subtitle: ReactNode;
  let action: ReactNode;
  if (signedIn) {
    subtitle =
      account !== null && !tokenOverrides ? (
        <T>
          Signed in as{" "}
          <Var>
            <RedactedSensitiveText
              value={account}
              ariaLabel={gt`Signed-in GitHub account`}
              revealTooltip={gt`Show account`}
              hideTooltip={gt`Hide account`}
            />
          </Var>
        </T>
      ) : tokenOverrides ? (
        gt`Signed in, but the token saved below is used while it can be read.`
      ) : (
        gt`Signed in`
      );
    action = (
      <Button size="xs" variant="outline" disabled={!canSignIn} onClick={() => void signOut()}>
        <T>Sign out</T>
      </Button>
    );
  } else if (waiting !== null) {
    subtitle = gt`Approve the app on GitHub to finish signing in.`;
    action = (
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          setState({ status: "idle" });
          void cancel({ environmentId, input: { provider: definition.kind, host } });
        }}
      >
        <T>Cancel</T>
      </Button>
    );
  } else {
    subtitle = gt`Allows far more GitHub requests per hour than a token or gh login.`;
    action = (
      <Button
        size="xs"
        disabled={!canSignIn || state.status === "starting"}
        onClick={() => void signIn()}
      >
        {state.status === "starting" ? <Spinner /> : null}
        {state.status === "failed" ? gt`Try again` : gt`Sign in with GitHub`}
      </Button>
    );
  }

  return (
    <section aria-labelledby={headingId} className="mh-set-source-part">
      <div className="mh-set-source-head">
        <h4 id={headingId}>
          <T>Sign in</T>
        </h4>
      </div>
      <div className="mh-set-item">
        <T3AppIcon className="size-8 shrink-0" />
        <div className="mh-set-item-body">
          <span className="mh-set-item-title">{appSignIn.appName}</span>
          <span className="mh-set-item-note">{subtitle}</span>
        </div>
        <div className="mh-set-item-end">{action}</div>
      </div>

      {waiting !== null ? (
        <div className="mh-set-source-code-step">
          <code className="mh-set-source-device">{waiting.userCode}</code>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={isCopied ? gt`Copied` : gt`Copy code`}
            onClick={() => copyToClipboard(waiting.userCode, undefined)}
          >
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </Button>
          <Button
            size="sm"
            render={<a href={waiting.verificationUri} target="_blank" rel="noreferrer noopener" />}
            onClick={() => copyToClipboard(waiting.userCode, undefined)}
          >
            <T>Copy code and open GitHub</T>
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </Button>
          <p role="status" className="mh-set-source-help">
            <T>
              Waiting for approval. The code expires at <Var>{expiryTime(waiting.expiresAt)}</Var>.
            </T>
          </p>
        </div>
      ) : null}

      {signedIn ? (
        <p className="mh-set-source-note mh-set-source-links">
          <span>
            <T>Reaches repositories in accounts and organizations that installed the app.</T>
          </span>
          <ExternalLink href={appSignIn.installUrl}>
            <T>Install on an organization</T>
          </ExternalLink>
          <ExternalLink href={appSignIn.revokeUrl}>
            <T>Manage on GitHub</T>
          </ExternalLink>
        </p>
      ) : null}

      {signOutFailed ? (
        <p role="alert" className="mh-set-source-error">
          <T>You are still signed in. Check the connection and try again.</T>
        </p>
      ) : null}
      {state.status === "failed" && !signedIn ? (
        <p role="alert" className="mh-set-source-error">
          {state.message}
        </p>
      ) : null}
    </section>
  );
}
