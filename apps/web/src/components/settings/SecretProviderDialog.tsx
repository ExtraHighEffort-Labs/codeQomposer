import type { EnvironmentId, SecretProviderConfig, SecretProviderId } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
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
import {
  draftFromSecretProvider,
  secretProviderFromDraft,
  type SecretProviderDraft,
} from "./SecretProviderDialog.logic";
import { focusDialogField, SettingsDialogField, useFieldChecks } from "./SettingsDialogField";

type SecretProviderField = keyof SecretProviderDraft;

/** Mounted per open, so each open starts from a fresh draft. */
export function SecretProviderDialog({
  onClose,
  environmentId,
  environmentLabel,
  existingIds,
  existing,
}: {
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly existingIds: ReadonlySet<string>;
  readonly existing?: { readonly id: SecretProviderId; readonly config: SecretProviderConfig };
}) {
  const messages = useMessages();
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [draft, setDraft] = useState<SecretProviderDraft>(
    existing ? draftFromSecretProvider(existing.config) : { name: "", account: "" },
  );
  const fields = useFieldChecks<SecretProviderField>();
  const result = secretProviderFromDraft(
    draft,
    existingIds,
    existing ? { mode: "edit", id: existing.id } : { mode: "add" },
    messages,
  );
  const issues = Result.isFailure(result) ? result.failure : {};
  const shown = (field: SecretProviderField) => (fields.judged(field) ? issues[field] : null);

  const update = (field: SecretProviderField, value: string) => {
    fields.edited(field);
    setDraft({ ...draft, [field]: value });
  };
  const save = (form: HTMLFormElement) => {
    fields.judgeAll(["name", "account"]);
    if (Result.isFailure(result)) {
      focusDialogField(form, result.failure.name === undefined ? "account" : "name");
      return;
    }
    updateSettings({ secretProviders: { [result.success.id]: result.success.config } });
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {existing ? gt`Edit ${{ label: existing.config.label }}` : gt`Add a 1Password provider`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Provider variables on <Var>{environmentLabel}</Var> can read values from it by name.
              Values are read with the op CLI on that server when a provider starts.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="secret-provider-form"
            noValidate
            className="mh-set-browser-form"
            onSubmit={(event) => {
              event.preventDefault();
              save(event.currentTarget);
            }}
          >
            <SettingsDialogField label={gt`Name`} error={shown("name")}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  placeholder={gt`Personal`}
                  value={draft.name}
                  onBlur={() => fields.left("name")}
                  onChange={(event) => update("name", event.target.value)}
                  maxLength={64}
                  autoFocus
                />
              )}
            </SettingsDialogField>
            <SettingsDialogField
              label={gt`Account`}
              error={shown("account")}
              help={
                <T>
                  The account shorthand, sign-in address without https://, or ID that op account
                  list shows.
                </T>
              }
            >
              {(control) => (
                <Input
                  {...control}
                  name="account"
                  placeholder="my.1password.com"
                  value={draft.account}
                  onBlur={() => fields.left("account")}
                  onChange={(event) => update("account", event.target.value)}
                  maxLength={253}
                  spellCheck={false}
                />
              )}
            </SettingsDialogField>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="secret-provider-form">
            {existing ? gt`Save changes` : gt`Add provider`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
