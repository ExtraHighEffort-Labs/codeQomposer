import { useAtomValue } from "@effect/atom-react";
import {
  isSecretReference,
  type EnvironmentId,
  type SecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import {
  readHostCredentialSettings,
  type SourceControlDefinition,
  type SourceControlHostCredentials,
} from "@t3tools/client-runtime/source-control-clients";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsGroup } from "./SettingsGroup";

const hasToken = (token: SettingsSecretValue | undefined) =>
  typeof token === "string" ? token.length > 0 : token !== undefined;

export function SourceControlTokenSettings({
  environmentId,
  environmentLabel,
  definition,
  credentials,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly definition: SourceControlDefinition;
  readonly credentials: SourceControlHostCredentials;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const id = useId();
  // Translates the GitHub definition's English `tokenAccess`.
  const tokenAccess =
    definition.kind === "github"
      ? gt`read and write access to pull requests and contents`
      : credentials.tokenAccess;
  const { tokens } = useEnvironmentSettings(environmentId, (settings) =>
    readHostCredentialSettings(settings, definition.kind),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `save ${definition.label} token`,
  });
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const defaultHost = definition.publicHost ?? "";
  const [host, setHost] = useState(defaultHost);
  const [hostMissing, setHostMissing] = useState(false);
  const [tokenMissing, setTokenMissing] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const secretSources = useSecretSources(environmentId);
  const [pending, setPending] = useState<{
    readonly key: string;
    readonly draft: string | SecretReference;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const normalizedHost = host.trim().toLowerCase();
  const savedToken = tokens[normalizedHost];
  const isSaved = hasToken(savedToken);
  const saved = Object.entries(tokens).filter(([, value]) => hasToken(value));
  const sourceKey = JSON.stringify([normalizedHost, savedToken ?? ""]);
  const draft =
    pending?.key === sourceKey ? pending.draft : isSecretReference(savedToken) ? savedToken : "";
  const submission = typeof draft === "string" ? draft.trim() : draft;
  const edit = (next: string | SecretReference) => {
    setTokenMissing(false);
    setSaveFailed(false);
    setPending({ key: sourceKey, draft: next });
  };

  const save = async (target: string, token: SettingsSecretValue) => {
    setSaving(true);
    setSaveFailed(false);
    const result = await updateSettings({
      environmentId,
      // Send the whole map; other tokens' redaction markers preserve their values.
      input: {
        patch: {
          sourceControlHosts: { [definition.kind]: { tokens: { ...tokens, [target]: token } } },
        },
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setPending(null);
      onSaved();
    } else setSaveFailed(true);
  };

  return (
    <form
      aria-labelledby={`${id}-heading`}
      noValidate
      className="mh-set-source-part"
      onSubmit={(event) => {
        event.preventDefault();
        setHostMissing(normalizedHost === "");
        setTokenMissing(submission === "");
        if (normalizedHost && submission !== "") void save(normalizedHost, submission);
      }}
    >
      <div className="mh-set-source-head">
        <h4 id={`${id}-heading`}>
          <T>Use a token</T>
        </h4>
      </div>
      <p className="mh-set-source-note">
        <T>
          <Var>{definition.label}</Var> works with a token alone, without the{" "}
          <Var>{credentials.cliLabel}</Var>. A saved token is used before{" "}
          <Var>
            <code className="mh-set-source-code">{credentials.tokenEnvVar}</code>
          </Var>{" "}
          and the{" "}
          <Var>
            <code className="mh-set-source-code">{credentials.cliName}</code>
          </Var>{" "}
          login.
        </T>
      </p>
      {/* Locked while saving: a successful save clears the draft, which would drop edits made mid-request. */}
      <fieldset disabled={saving || !canUpdate} className="mh-set-source-fieldset">
        {saved.length > 0 ? (
          <SettingsGroup>
            {saved.map(([savedHost, value]) => (
              <div key={savedHost} className="mh-set-item">
                <div className="mh-set-item-body">
                  <span className="mh-set-item-title">{savedHost}</span>
                  <span className="mh-set-item-note">
                    {isSecretReference(value) ? (
                      <T>Token read from a secret provider</T>
                    ) : (
                      <T>Token saved</T>
                    )}
                  </span>
                </div>
                <div className="mh-set-item-end">
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Remove the token for ${{ host: savedHost }}`}
                    onClick={() => void save(savedHost, "")}
                  >
                    <T>Remove</T>
                  </Button>
                </div>
              </div>
            ))}
          </SettingsGroup>
        ) : null}
        <div className="mh-set-source-fields">
          <div className="mh-set-source-field">
            <label htmlFor={`${id}-host`}>
              <T>Host</T>
            </label>
            <Input
              dir="ltr"
              id={`${id}-host`}
              autoComplete="off"
              spellCheck={false}
              size="sm"
              placeholder={defaultHost}
              value={host}
              aria-invalid={hostMissing || undefined}
              aria-describedby={hostMissing ? `${id}-host-error` : `${id}-host-help`}
              onBlur={() => setHostMissing(normalizedHost === "")}
              onChange={(event) => {
                setHostMissing(false);
                setHost(event.target.value);
              }}
            />
            {hostMissing ? (
              <p id={`${id}-host-error`} role="alert" className="mh-set-source-error">
                {defaultHost
                  ? gt`Enter the host the token is for, such as ${{ host: defaultHost }}.`
                  : gt`Enter the host the token is for.`}
              </p>
            ) : (
              <p id={`${id}-host-help`} className="mh-set-source-help">
                <T>Change it for a server of your own.</T>
              </p>
            )}
          </div>
          <div className="mh-set-source-field">
            <label htmlFor={`${id}-token`}>
              <T>Token</T>
            </label>
            <SecretSourceInput
              id={`${id}-token`}
              size="sm"
              aria-label={gt`${{ host: definition.label }} token`}
              aria-invalid={tokenMissing || undefined}
              aria-describedby={tokenMissing ? `${id}-token-error` : `${id}-token-help`}
              environmentId={environmentId}
              configured={isSaved && !isSecretReference(savedToken)}
              value={draft}
              sources={secretSources}
              onChange={(event) => edit(event.target.value)}
              onSecretChange={(secret) => edit(secret ?? "")}
            />
            {tokenMissing ? (
              <p id={`${id}-token-error`} role="alert" className="mh-set-source-error">
                <T>Paste a token to save.</T>
              </p>
            ) : (
              <p id={`${id}-token-help`} className="mh-set-source-help">
                <T>
                  Give it <Var>{tokenAccess}</Var>.
                </T>{" "}
                {normalizedHost || defaultHost ? (
                  <InlineButton
                    render={
                      <a
                        href={credentials.newTokenUrl(normalizedHost || defaultHost)}
                        target="_blank"
                        rel="noreferrer noopener"
                      />
                    }
                  >
                    <T>Create a token</T>
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </InlineButton>
                ) : null}
              </p>
            )}
          </div>
        </div>
        {saveFailed ? (
          <p role="alert" className="mh-set-source-error">
            <T>The change was not saved. Check the connection and try again.</T>
          </p>
        ) : null}
        <div className="mh-set-source-actions">
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? <T>Saving</T> : <T>Save token</T>}
          </Button>
          <p className="mh-set-source-help">
            {!canUpdate
              ? gt`This connection cannot change settings on ${{ environment: environmentLabel }}.`
              : isSaved
                ? gt`Replaces the token saved for ${{ host: normalizedHost }}.`
                : saved.length === 0
                  ? gt`No token saved.`
                  : null}
          </p>
        </div>
      </fieldset>
    </form>
  );
}
