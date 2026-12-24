import type { EnvironmentId, UnifiedSettings } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { textDirection } from "../../textDirection";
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
import { AddUsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsSection } from "./settingsLayout";

const CLI_PROXY_NAME = "CLI Proxy";

export function UsageProviderSettings({
  environmentId,
  environmentLabel,
  sources,
  readOnly,
  anchor = true,
  named = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
  /** The one section of its kind that a search result scrolls to. */
  readonly anchor?: boolean;
  /** Says which environment it belongs to, where a page shows several. */
  readonly named?: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [adding, setAdding] = useState<"cliproxy" | "http" | null>(null);
  const entries = Object.entries(sources);
  const target = searchableSetting("usage-providers");

  return (
    <>
      <SettingsSection
        {...(anchor ? { id: target.id } : {})}
        title={named ? gt`Usage sources on ${{ environment: environmentLabel }}` : target.title}
        description={gt`Agents report their own usage. Add a CLIProxyAPI hub to read the accounts behind it, or an HTTP source that returns your own quotas.`}
        headerAction={
          !readOnly ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setAdding("cliproxy")}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add hub</T>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setAdding("http")}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add HTTP source</T>
              </Button>
            </div>
          ) : null
        }
      >
        {entries.length === 0 ? (
          <div className="mh-set-empty">
            <b>
              <T>No usage sources yet</T>
            </b>
            <p>
              {readOnly
                ? gt`Only what agents report themselves is shown.`
                : gt`Add one to see quotas your agents do not report themselves.`}
            </p>
          </div>
        ) : (
          entries.map(([id, source]) => {
            const label = source.label?.trim() || source.url;
            const kindLabel = source.kind === "http" ? gt`HTTP quota source` : CLI_PROXY_NAME;
            return (
              <div key={id} className="mh-set-item">
                <div className="mh-set-item-body">
                  <h3
                    className="mh-set-item-title"
                    dir={label === source.url ? undefined : textDirection(label)}
                  >
                    {label}
                  </h3>
                  <span className="mh-set-item-note">
                    {label === source.url ? kindLabel : `${kindLabel} · ${source.url}`}
                  </span>
                </div>
                <div className="mh-set-item-end">
                  {source.enabled ? null : gt({ context: "usage hub state" })`Off`}
                  {readOnly ? null : (
                    <RemoveUsageProviderButton
                      kind={source.kind}
                      label={label}
                      onConfirm={() => updateSettings({ usageLimitSources: { [id]: null } })}
                    />
                  )}
                </div>
              </div>
            );
          })
        )}
      </SettingsSection>
      {adding && !readOnly ? (
        <AddUsageLimitSourceDialog
          open
          kind={adding}
          onOpenChange={(open) => {
            if (!open) setAdding(null);
          }}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
        />
      ) : null}
    </>
  );
}

function RemoveUsageProviderButton({
  kind,
  label,
  onConfirm,
}: {
  readonly kind: "cliproxy" | "http";
  readonly label: string;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost-muted"
        aria-label={gt`Remove ${{ name: label }}`}
        onClick={() => setOpen(true)}
      >
        <T>Remove</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{label}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {kind === "http" ? (
                <T>
                  This deletes the saved address and token from this environment, and its quotas
                  leave Usage and timing. The endpoint itself does not change.
                </T>
              ) : (
                <T>
                  This deletes the hub's management key from this environment, and its accounts
                  leave Usage and timing. The hub itself does not change. To add it again you need
                  its URL and key.
                </T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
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
              {kind === "http" ? <T>Remove source</T> : <T>Remove hub</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
