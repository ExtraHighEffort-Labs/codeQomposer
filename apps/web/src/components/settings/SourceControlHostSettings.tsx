import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SourceControlDefinition } from "@t3tools/client-runtime/source-control-clients";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
import { SettingsGroup } from "./SettingsGroup";

export function SourceControlHostSettings({
  environmentId,
  environmentLabel,
  definition,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly definition: SourceControlDefinition & {
    readonly settings: NonNullable<SourceControlDefinition["settings"]>;
  };
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const saved = useEnvironmentSettings(
    environmentId,
    (settings) => settings.sourceControlHosts[definition.kind],
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `save ${definition.label} settings`,
  });
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const formDefinition = { settingsSchema: definition.settings };
  const hasSaved = Object.values(saved ?? {}).some((value) => value !== "");

  const save = async (fields: Record<string, unknown>) => {
    setSaving(true);
    setSaveFailed(false);
    const result = await updateSettings({
      environmentId,
      input: { patch: { sourceControlHosts: { [definition.kind]: fields } } },
    });
    setSaving(false);
    if (result._tag === "Success") onSaved();
    else setSaveFailed(true);
  };

  return (
    // Locked while saving, so an edit made mid-request is not overwritten by the saved value.
    <fieldset disabled={saving || !canUpdate} className="mh-set-source-fieldset">
      <SettingsGroup>
        <ProviderSettingsForm
          definition={formDefinition}
          value={saved ?? {}}
          idPrefix={`source-control-${definition.kind}-${environmentId}`}
          environmentId={environmentId}
          onChange={(next) => {
            const fields = next ?? {};
            const changed = Object.fromEntries(
              Object.entries(fields).filter(([key, value]) => !Equal.equals(saved?.[key], value)),
            );
            const cleared = Object.keys(saved ?? {}).filter((key) => !(key in fields));
            void save({ ...changed, ...Object.fromEntries(cleared.map((key) => [key, ""])) });
          }}
        />
      </SettingsGroup>
      {saveFailed ? (
        <p role="alert" className="mh-set-source-error">
          <T>The change was not saved. Check the connection and try again.</T>
        </p>
      ) : null}
      <div className="mh-set-source-actions">
        <p role="status" className="mh-set-source-help">
          {!canUpdate
            ? gt`This connection cannot change settings on ${{ environment: environmentLabel }}.`
            : saving
              ? gt`Saving`
              : hasSaved
                ? gt`Saved on ${{ environment: environmentLabel }}. A field saves when you leave it.`
                : gt`Nothing saved. A field saves when you leave it.`}
        </p>
        {hasSaved ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Remove everything saved for ${{ host: definition.label }}`}
            onClick={() =>
              void save(Object.fromEntries(Object.keys(saved ?? {}).map((key) => [key, ""])))
            }
          >
            <T>Remove</T>
          </Button>
        ) : null}
      </div>
    </fieldset>
  );
}
