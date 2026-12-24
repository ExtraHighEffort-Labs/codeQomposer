import { T, useGT, plural, part } from "gt-react";
import { useState } from "react";
import * as Option from "effect/Option";
import type { SshDeviceHostConfig } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, MonitorIcon, XIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { DeviceHostAvailability } from "../device/DeviceHostAvailability";
import {
  focusDialogField,
  SettingsDialogField,
  SettingsDialogMore,
  useFieldChecks,
} from "./SettingsDialogField";
import { useHostConnectionChecks } from "./useHostConnectionChecks";
import {
  deviceHostConnectionKey,
  parseDeviceHostDraft,
  type DeviceHostCheckTarget,
} from "./deviceHostConnectionChecks";

const EXAMPLE_HOST_NAME = "Mac mini";

type DeviceHostField = "label" | "target" | "port";
const CONNECTION_FIELDS: readonly DeviceHostField[] = ["target", "port"];
const DEVICE_HOST_FIELDS: readonly DeviceHostField[] = ["label", ...CONNECTION_FIELDS];

export function DeviceHostEditor({
  host,
  isNew,
  removed,
  targets,
  busy,
  onSave,
  onClose,
}: {
  host: SshDeviceHostConfig;
  isNew: boolean;
  /** Another client or an agent removed the host being edited, and saving would add it back. */
  removed: boolean;
  targets: ReadonlyArray<DeviceHostCheckTarget>;
  busy: boolean;
  onSave: (host: SshDeviceHostConfig) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      {/* The form owns the draft so a keystroke re-renders it, not the dialog chrome. */}
      <DialogPopup showCloseButton={!busy}>
        <DeviceHostEditorForm
          host={host}
          isNew={isNew}
          removed={removed}
          targets={targets}
          busy={busy}
          onSave={onSave}
          onClose={onClose}
        />
      </DialogPopup>
    </Dialog>
  );
}

function DeviceHostEditorForm({
  host,
  isNew,
  removed,
  targets,
  busy,
  onSave,
  onClose,
}: {
  host: SshDeviceHostConfig;
  isNew: boolean;
  removed: boolean;
  targets: ReadonlyArray<DeviceHostCheckTarget>;
  busy: boolean;
  onSave: (host: SshDeviceHostConfig) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(host);
  const [expandedChecks, setExpandedChecks] = useState<{ key: string; open: boolean } | null>(null);
  const { checks, testConnection } = useHostConnectionChecks(targets);
  const connectionKey = deviceHostConnectionKey(draft);
  const results = checks[connectionKey];
  const checking = Object.values(results ?? {}).some((check) => check.status === "pending");
  const input = parseDeviceHostDraft({ ...draft, label: draft.label.trim() || draft.target });
  const fields = useFieldChecks<DeviceHostField>();
  const targetOnly = { kind: "ssh", id: draft.id, label: "host", target: draft.target } as const;
  const problems: Record<DeviceHostField, string | null> = {
    label: draft.label.trim() ? null : gt`Enter a name.`,
    target: !draft.target.trim()
      ? gt`Enter the machine to connect to.`
      : Option.isNone(parseDeviceHostDraft(targetOnly))
        ? gt`Use user@host or an SSH alias, with no spaces and no dash at the start.`
        : null,
    port:
      draft.port === undefined ||
      Option.isSome(parseDeviceHostDraft({ ...targetOnly, target: "host", port: draft.port }))
        ? null
        : gt`Use a whole number from 1 to 65535.`,
  };
  const shown = (field: DeviceHostField) => (fields.judged(field) ? problems[field] : null);
  /** Judges the given fields and takes the keyboard to the first bad one. */
  const passes = (form: HTMLFormElement | null, names: readonly DeviceHostField[]) => {
    fields.judgeAll(names);
    const bad = names.find((name) => problems[name] !== null);
    if (bad && form) focusDialogField(form, bad);
    return bad === undefined;
  };
  const failed = Object.values(results ?? {}).filter((check) => check.status === "failed").length;
  const checksOpen =
    targets.length === 1 ||
    (expandedChecks?.key === connectionKey ? expandedChecks.open : failed > 0);
  const checkSummary = checking
    ? gt`Checking environments…`
    : results
      ? failed
        ? gt`${{ failed }} of ${{ total: targets.length }} failed`
        : gt`Connection checks passed`
      : gt`Check access before saving`;
  return (
    <form
      noValidate
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || checking || removed) return;
        if (!passes(event.currentTarget, DEVICE_HOST_FIELDS)) return;
        if (Option.isSome(input)) onSave(input.value);
      }}
    >
      <DialogHeader>
        <DialogTitle>{isNew ? gt`Add device host` : gt`Edit device host`}</DialogTitle>
        <DialogDescription>
          {targets.length === 1
            ? gt`Connect from ${{ environment: targets[0]?.label }}.`
            : gt`${plural(
                { count: targets.length },
                {
                  other: part`Connect from ${{ count: targets.length }} selected environments.`,
                },
              )}`}{" "}
          <T>Hosts on the same machine are skipped.</T>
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
                disabled={busy}
                onBlur={() => fields.left("label")}
                onChange={(event) => {
                  const label = event.target.value;
                  fields.edited("label");
                  setDraft((current) => ({ ...current, label }));
                }}
                placeholder={EXAMPLE_HOST_NAME}
              />
            )}
          </SettingsDialogField>
          <SettingsDialogField label={gt`SSH target`} error={shown("target")}>
            {(control) => (
              <Input
                {...control}
                name="target"
                dir="ltr"
                required
                value={draft.target}
                disabled={busy}
                onBlur={() => fields.left("target")}
                onChange={(event) => {
                  const target = event.target.value;
                  fields.edited("target");
                  setDraft((current) => ({ ...current, target }));
                }}
                placeholder={gt`user@host or SSH alias`}
              />
            )}
          </SettingsDialogField>
          <SettingsDialogMore
            title={<T>SSH options</T>}
            open={host.port !== undefined || host.identityFile !== undefined || undefined}
          >
            <p>
              <T>Optional. Resolved separately on each environment.</T>
            </p>
            <SettingsDialogField label={gt`Identity file`}>
              {(control) => (
                <Input
                  {...control}
                  dir="ltr"
                  value={draft.identityFile ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    const identityFile = event.target.value;
                    setDraft((current) => {
                      const { identityFile: _, ...rest } = current;
                      return identityFile ? { ...rest, identityFile } : rest;
                    });
                  }}
                  placeholder={gt`SSH config default`}
                />
              )}
            </SettingsDialogField>
            <SettingsDialogField label={gt`Port`} error={shown("port")}>
              {(control) => (
                <Input
                  {...control}
                  name="port"
                  className="max-w-32"
                  type="number"
                  min={1}
                  max={65535}
                  value={draft.port === undefined || Number.isNaN(draft.port) ? "" : draft.port}
                  disabled={busy}
                  onBlur={() => fields.left("port")}
                  // Text the browser cannot read as a number has the value "", so onChange can
                  // miss it. It is kept as NaN, or it would save as the default port.
                  onInput={(event) => {
                    const { value, valueAsNumber, validity } = event.currentTarget;
                    const port = value === "" && !validity.badInput ? undefined : valueAsNumber;
                    fields.edited("port");
                    setDraft((current) => {
                      const { port: _, ...rest } = current;
                      return port === undefined ? rest : { ...rest, port };
                    });
                  }}
                  placeholder={gt({ context: "uses the default SSH port" })`Default`}
                />
              )}
            </SettingsDialogField>
          </SettingsDialogMore>
          <Collapsible
            open={checksOpen}
            onOpenChange={(open) => setExpandedChecks({ key: connectionKey, open })}
            render={<div className="mh-set-browser-check" />}
          >
            <div className="mh-set-browser-check-head">
              {targets.length === 1 ? (
                <p role="status">{checkSummary}</p>
              ) : (
                <div className="[--inline-button-white-space:normal]">
                  <CollapsibleTrigger
                    disabled={!results}
                    aria-label={gt`${{ summary: checkSummary }}. Per-machine results`}
                    render={<InlineButton tone="muted" />}
                  >
                    <span role="status" className="text-left">
                      {checkSummary}
                    </span>
                    {results ? (
                      <ChevronDownIcon
                        aria-hidden
                        className={`size-3 shrink-0 ${checksOpen ? "rotate-180" : ""}`}
                      />
                    ) : null}
                  </CollapsibleTrigger>
                </div>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || checking}
                onClick={(event) => {
                  if (!passes(event.currentTarget.form, CONNECTION_FIELDS)) return;
                  if (Option.isSome(input)) void testConnection(input.value);
                }}
              >
                {checking ? <Spinner size="xs" /> : null} <T>Test connection</T>
              </Button>
            </div>
            {results ? (
              <CollapsiblePanel render={<ul className="mh-set-browser-check-list" />}>
                {targets.map((target) => {
                  const result = results[target.environmentId];
                  if (!result) return null;
                  return (
                    <li key={target.environmentId}>
                      <div className="mh-set-browser-check-name">
                        <span dir="auto">{target.label}</span>
                        <span data-tone={result.status === "failed" ? "bad" : undefined}>
                          {result.status === "pending" ? (
                            <>
                              <Spinner size="xs" /> <T>Checking…</T>
                            </>
                          ) : result.status === "local" ? (
                            <>
                              <MonitorIcon className="size-3" /> <T>Already available locally</T>
                            </>
                          ) : result.status === "failed" ? (
                            <>
                              <XIcon className="size-3" />{" "}
                              {gt({ context: "connection check status" })`Failed`}
                            </>
                          ) : (
                            <>
                              <CheckIcon className="size-3" /> <T>Connected</T>
                            </>
                          )}
                        </span>
                      </div>
                      {result.status === "connected" ? (
                        <DeviceHostAvailability platforms={result.platforms} />
                      ) : null}
                      {result.status === "failed" ? <pre>{result.error}</pre> : null}
                    </li>
                  );
                })}
              </CollapsiblePanel>
            ) : null}
          </Collapsible>
          {removed ? (
            <p role="alert" className="mh-set-browser-error">
              <T>This device host no longer exists.</T>
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={busy || checking || removed}>
          {busy ? <Spinner size="xs" /> : null} <T>Save host</T>
        </Button>
      </DialogFooter>
    </form>
  );
}
