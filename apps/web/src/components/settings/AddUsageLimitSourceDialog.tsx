import type { EnvironmentId, SecretReference, UnifiedSettings } from "@t3tools/contracts";
import { parseUrl } from "@t3tools/shared/url";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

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
import { sourceIdFromUrl } from "./AddUsageLimitSourceDialog.logic";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

/** Send the key once to server secret storage; settings retain only a redaction marker. */
export function AddUsageLimitSourceDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
  sources,
  kind = "cliproxy",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly kind?: "cliproxy" | "http";
  readonly sources: UnifiedSettings["usageLimitSources"];
}) {
  const gt = useGT();
  const formId = useId();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const secretSources = useSecretSources(environmentId);
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>("");
  const [keyValid, setKeyValid] = useState(true);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [keyMissing, setKeyMissing] = useState(false);
  const [keyTouched, setKeyTouched] = useState(false);
  const managementKey = typeof keyDraft === "string" ? keyDraft.trim() : keyDraft;
  const trimmedUrl = url.trim();
  const http = kind === "http";
  const endpoint = parseUrl(trimmedUrl);
  const urlValid = http
    ? endpoint !== null &&
      /^https?:$/.test(endpoint.protocol) &&
      !endpoint.username &&
      !endpoint.password
    : trimmedUrl.length > 0;
  const canSave = keyValid && urlValid && (http || managementKey !== "");

  const reset = () => {
    setLabel("");
    setUrl("");
    setKeyDraft("");
    setKeyValid(true);
    setUrlInvalid(false);
    setKeyMissing(false);
    setKeyTouched(false);
  };

  const save = () => {
    setUrlInvalid(!urlValid);
    setKeyMissing(!http && managementKey === "");
    if (!canSave) return;
    const id = sourceIdFromUrl(trimmedUrl, sources, kind);
    updateSettings({
      usageLimitSources: {
        [id]: {
          kind,
          ...(label.trim() ? { label: label.trim() } : {}),
          url: trimmedUrl,
          managementKey,
          enabled: true,
        },
      },
    });
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {http ? <T>Add an HTTP quota source</T> : <T>Add a CLIProxyAPI hub</T>}
          </DialogTitle>
          <DialogDescription>
            {http ? (
              <T>
                Read quotas from an endpoint on <Var>{environmentLabel}</Var>.
              </T>
            ) : (
              <T>
                Show the quota of every Codex, Claude and Grok account the hub pools, next to the
                providers on <Var>{environmentLabel}</Var>.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="mh-set-agent-field">
              <label htmlFor="usage-source-url">
                {http ? <T>Endpoint URL</T> : <T>Hub URL</T>}
              </label>
              <Input
                id="usage-source-url"
                placeholder={http ? "http://127.0.0.1:8080/quota" : "https://hub.example.com:8318"}
                value={url}
                aria-describedby="usage-source-url-help"
                aria-invalid={urlInvalid || undefined}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setUrlInvalid(false);
                }}
                onBlur={() => setUrlInvalid(!urlValid)}
                spellCheck={false}
                autoFocus
              />
              <p
                id="usage-source-url-help"
                role={urlInvalid ? "alert" : undefined}
                className={urlInvalid ? "mh-set-agent-problem" : "mh-set-row-note"}
              >
                {http
                  ? urlInvalid
                    ? gt`Enter a full http or https address with no name or password in it.`
                    : gt`The address that returns the quotas.`
                  : urlInvalid
                    ? gt`Enter the address of the hub.`
                    : gt`The address the hub listens on, with its port.`}
              </p>
            </div>
            <div
              className="mh-set-agent-field"
              onBlur={(event) => {
                // Moving to the key's own source menu does not leave the field.
                if (!http && keyTouched && !event.currentTarget.contains(event.relatedTarget))
                  setKeyMissing(managementKey === "");
              }}
            >
              <label htmlFor="usage-source-key">
                {http ? <T>Bearer token (optional)</T> : <T>Management key</T>}
              </label>
              <SecretSourceInput
                id="usage-source-key"
                aria-label={http ? gt`Bearer token (optional)` : gt`Management key`}
                aria-describedby="usage-source-key-help"
                aria-invalid={keyMissing || undefined}
                value={keyDraft}
                sources={secretSources}
                environmentId={environmentId}
                onChange={(event) => {
                  setKeyDraft(event.target.value);
                  setKeyTouched(true);
                  setKeyMissing(false);
                }}
                onSecretChange={(secret) => {
                  setKeyDraft(secret ?? "");
                  setKeyMissing(false);
                }}
                onValidityChange={setKeyValid}
              />
              <p
                id="usage-source-key-help"
                role={keyMissing ? "alert" : undefined}
                className={keyMissing ? "mh-set-agent-problem" : "mh-set-row-note"}
              >
                {keyMissing
                  ? gt`Enter the hub's management key.`
                  : gt`Sent to this environment once and not shown again.`}
              </p>
            </div>
            <div className="mh-set-agent-field">
              <label htmlFor="usage-source-label">
                <T>Label (optional)</T>
              </label>
              <Input
                id="usage-source-label"
                placeholder={
                  http ? gt`Defaults to the endpoint URL` : gt`Defaults to the hub's host name`
                }
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
          >
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            {http ? <T>Add source</T> : <T>Add hub</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
