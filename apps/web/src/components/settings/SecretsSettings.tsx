import type { EnvironmentId, SecretProviderConfig, SecretProviderId } from "@t3tools/contracts";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import { OnePasswordIcon, type Icon } from "../Icons";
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
import { SecretProviderDialog } from "./SecretProviderDialog";
import { classifySecretProvider } from "./SecretProviderDialog.logic";
import { secretProviderUses } from "./SecretsSettings.logic";
import {
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsSection, SettingsLoadingNotice } from "./settingsLayout";

const SECRET_PROVIDER_KINDS: Readonly<
  Record<string, { readonly name: string; readonly icon: Icon }>
> = {
  one_password: { name: "1Password", icon: OnePasswordIcon },
};

export function SecretsSettingsPanel() {
  const setting = useSearchableSetting();
  const { scope, environment, configPending } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  if (connected && environment.serverConfig?.secretProviderSettings === true) {
    return (
      <EnvironmentSecretProviders
        key={environment.environmentId}
        environment={environment}
        projectScoped={scope.kind === "project" || scope.kind === "checkout"}
      />
    );
  }
  return (
    <SettingsPageContainer>
      <SettingsSection {...setting("secret-providers")}>
        {connected && environment.serverConfig === null ? (
          <p className="mh-set-hint" role="status">
            <T>
              Loading settings from <Var>{environment.label}</Var>…
            </T>
          </p>
        ) : configPending ? (
          <SettingsLoadingNotice />
        ) : connected ? (
          <div className="mh-set-empty">
            <b>
              <T>
                <Var>{environment.label}</Var> is out of date
              </T>
            </b>
            <p>
              <T>
                Update codeQomposer on <Var>{environment.label}</Var> to manage its secret
                providers.
              </T>
            </p>
            <Button
              variant="outline"
              size="sm"
              render={<Link to="/settings/connections" replace />}
            >
              <T>Open Connections</T>
            </Button>
          </div>
        ) : environment ? (
          <div className="mh-set-empty">
            <b>
              <T>
                <Var>{environment.label}</Var> is not connected
              </T>
            </b>
            <p>
              <T>Reconnect it to manage its secret providers.</T>
            </p>
            <Button
              variant="outline"
              size="sm"
              render={<Link to="/settings/connections" replace />}
            >
              <T>Open Connections</T>
            </Button>
          </div>
        ) : (
          <div className="mh-set-empty">
            <b>
              <T>No environment connected</T>
            </b>
            <p>
              <T>
                Connect an environment to manage the secret providers its provider variables read
                from.
              </T>
            </p>
            <Button
              variant="outline"
              size="sm"
              render={<Link to="/settings/connections" replace />}
            >
              <T>Open Connections</T>
            </Button>
          </div>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function EnvironmentSecretProviders({
  environment,
  projectScoped,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectScoped: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const environmentId = environment.environmentId;
  const sessionState = useEnvironmentSessionState(environmentId);
  // The server requires the same grant for secret providers as for provider settings.
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: sessionState.data,
      isPending: sessionState.isPending,
      hasError: sessionState.hasError,
    }),
  });
  const readOnly = access.kind !== "editable" || projectScoped;
  const providers = useEnvironmentSettings(environmentId, (settings) => settings.secretProviders);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [dialog, setDialog] = useState<
    null | { readonly mode: "add" } | { readonly mode: "edit"; readonly id: SecretProviderId }
  >(null);
  const entries = Object.entries(providers) as Array<[SecretProviderId, SecretProviderConfig]>;
  const editingConfig = dialog?.mode === "edit" ? providers[dialog.id] : undefined;
  const editing =
    dialog?.mode === "edit" && editingConfig !== undefined
      ? { id: dialog.id, config: editingConfig }
      : undefined;
  const addProvider = !readOnly ? (
    <Button size="sm" variant="outline" onClick={() => setDialog({ mode: "add" })}>
      <PlusIcon aria-hidden />
      <T>Add provider</T>
    </Button>
  ) : null;
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...setting("secret-providers")}
        headerAction={entries.length > 0 ? addProvider : null}
      >
        {projectScoped ? (
          <p className="mh-set-hint">
            <T>Environment-wide setting. Select All projects to change it.</T>
          </p>
        ) : access.kind === "loading" ? (
          <p className="mh-set-hint" role="status">
            <T>Checking what you can change…</T>
          </p>
        ) : access.kind === "read-only" ? (
          <p className="mh-set-hint">
            <T>
              This connection can view the secret providers on <Var>{environment.label}</Var>, not
              change them.
            </T>
          </p>
        ) : null}
        {entries.length === 0 ? (
          <div className="mh-set-empty">
            <b>
              <T>No secret providers</T>
            </b>
            <p>
              <T>Add a 1Password account, then pick it as the source of a provider variable.</T>
            </p>
            {addProvider}
          </div>
        ) : (
          <ul className="s2-b08-list" data-stage2="B08" aria-label={gt`Secret providers`}>
            {entries.map(([id, config]) => {
              const classified = classifySecretProvider(config);
              const kind =
                classified.kind === "unsupported"
                  ? undefined
                  : SECRET_PROVIDER_KINDS[classified.kind];
              return (
                <li key={id} className="s2-b08-item">
                  {kind ? <kind.icon aria-hidden className="size-4.5" /> : null}
                  <span className="mh-set-item-body">
                    <span className="mh-set-item-title">{config.label}</span>
                    <span className="mh-set-item-note">
                      {classified.kind === "one_password" && kind ? (
                        <span className="mh-set-browser-account">
                          {kind.name}{" "}
                          <RedactedSensitiveText
                            value={classified.account}
                            ariaLabel={gt`Toggle account visibility`}
                            revealTooltip={gt`Click to reveal account`}
                            hideTooltip={gt`Click to hide account`}
                            className="max-w-full truncate"
                          />
                        </span>
                      ) : (
                        gt`Unsupported provider (${{ kind: config.kind }})`
                      )}
                    </span>
                  </span>
                  {readOnly ? null : (
                    <span className="mh-set-item-end">
                      {kind ? (
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={gt`Edit ${{ name: config.label }}`}
                          onClick={() => setDialog({ mode: "edit", id })}
                        >
                          <T>Edit</T>
                        </Button>
                      ) : null}
                      <RemoveSecretProviderButton
                        environmentId={environmentId}
                        id={id}
                        label={config.label}
                        onConfirm={() => updateSettings({ secretProviders: { [id]: null } })}
                      />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="s2-b08-hint">
          {gt`Only the provider and its account reference are saved here. Secret values stay in the provider and never appear in settings.`}
        </p>
      </SettingsSection>
      {dialog !== null && !readOnly && (dialog.mode === "add" || editing !== undefined) ? (
        <SecretProviderDialog
          onClose={() => setDialog(null)}
          environmentId={environmentId}
          environmentLabel={environment.label}
          existingIds={new Set(Object.keys(providers))}
          {...(editing === undefined ? {} : { existing: editing })}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function RemoveSecretProviderButton({
  environmentId,
  id,
  label,
  onConfirm,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: SecretProviderId;
  readonly label: string;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={gt`Remove ${{ name: label }}`}
        onClick={() => setOpen(true)}
      >
        {gt({ context: "verb, removes a secret provider" })`Remove`}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <SecretProviderRemoval environmentId={environmentId} id={id} label={label} />
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              <T>Remove provider</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** Mounted while the dialog is open, so what reads from the provider is only looked up then. */
function SecretProviderRemoval({
  environmentId,
  id,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: SecretProviderId;
  readonly label: string;
}) {
  const messages = useMessages();
  const uses = secretProviderUses(useEnvironmentSettings(environmentId), id, messages);
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          <T>
            Remove <Var>{label}</Var>?
          </T>
        </AlertDialogTitle>
        <AlertDialogDescription>
          {uses.length === 0 ? (
            <T>
              Nothing reads from <Var>{label}</Var>. The secrets themselves are untouched.
            </T>
          ) : (
            <T>
              These read from <Var>{label}</Var> and will be unset. The secrets themselves are
              untouched.
            </T>
          )}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {uses.length > 0 ? (
        <ul className="mh-set-names">
          {uses.map((use) => (
            <li key={use.id}>{use.label}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
