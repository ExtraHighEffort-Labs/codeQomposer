import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { Spinner } from "~/components/ui/spinner";

import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ArrowUpCircleIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Clock3Icon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  LayersIcon,
  LogInIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  RotateCwIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
  LockIcon,
  LockOpenIcon,
} from "lucide-react";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { msg, T, useGT, useMessages, Var, plural, part as gtPart } from "gt-react";
import {
  isProviderDriverKind,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type AcpRegistryUrlAuthAction,
  type EnvironmentId,
  type ProjectId,
  type SecretReference,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";

import {
  type CustomModelDefinition,
  readCustomModelEntries,
  toCustomModelSetting,
} from "@t3tools/shared/model";
import { cn } from "../../lib/utils";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { containsSignInAddress } from "@t3tools/client-runtime/state/provider-instance-display";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SecretSourceInput, type SecretSource } from "./SecretSourceInput";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { ManagedControl, ManagedNotice } from "../ManagedPolicy";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { disallowedProviderMessage, isManagedDriverAllowed } from "@t3tools/contracts";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type {
  ProviderClientDefinition,
  ProviderEnvironmentField,
} from "@t3tools/provider-core/client";
import {
  deriveProviderSettingsFields,
  ProviderSettingsForm,
  reconcileRowsDraft,
  seedRowsDraft,
} from "./ProviderSettingsForm";
import { ProviderModelsSection } from "./ProviderModelsSection";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";
import { billingText, providerSetupGuide } from "../../onboarding/providerSetupGuide";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";
import { UsageAccessReads } from "../usage/UsageAccessReads";
import { AcpSessionManagementSection } from "./AcpSessionManagementSection";
import { managesAcpSessions } from "./AcpSessionManagementSection.logic";
import { ProviderFeatureSupport } from "./ProviderFeatureSupport";
import { ProviderAgentFoldedPart, ProviderAgentPart } from "./ProviderAgentPart";
import {
  type CustomModelSave,
  customModelsKey,
  pendingCustomModelSaves,
  settleCustomModelSave,
} from "./customModelSaves.logic";
import { getProviderRestartNotice } from "../ProviderUpdateLaunchNotification.logic";
import { ProviderStatusNotice } from "./ProviderStatusNotice";
import {
  getProviderReinstallCommand,
  getProviderVersionAdvisoryPresentation,
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionLabel,
  providerAuthLabel,
} from "./providerStatus";

const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const ENVIRONMENT_VARIABLE_NAME_PLACEHOLDER = "VARIABLE_NAME";

let environmentVariableDraftId = 0;
const DRAFT_ROW_ID_PREFIX = "provider-env-";
const nextEnvironmentVariableDraftId = () =>
  `${DRAFT_ROW_ID_PREFIX}${environmentVariableDraftId++}`;

type EnvironmentDraftRow = {
  readonly id: string;
  readonly name: string;
  readonly value: ProviderInstanceEnvironmentVariable["value"];
  readonly sensitive: boolean;
  readonly valueRedacted?: boolean;
};

let savedEnvironmentVariableRowId = 0;

function makeEnvironmentDraftRow(
  variable: ProviderInstanceEnvironmentVariable,
  id: string,
): EnvironmentDraftRow {
  return {
    id,
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    ...(variable.valueRedacted !== undefined ? { valueRedacted: variable.valueRedacted } : {}),
  };
}

// A blank row is skipped; any other row with a bad name, or a saved secret with no name, holds back every edit.
function environmentRowBlocksPublish(row: EnvironmentDraftRow): boolean {
  const name = row.name.trim();
  if (ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) return false;
  return (
    name.length > 0 || row.value !== "" || row.sensitive !== true || row.valueRedacted === true
  );
}

// A reseed gives each variable the id of the next unclaimed row with its current name, so another
// tab's edit neither remounts a row mid-typing nor hands its typed value to another variable.
function toEnvironmentDraftRows(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  previousRows: ReadonlyArray<EnvironmentDraftRow> = [],
) {
  const unclaimed = [...previousRows];
  return environment.map((variable) => {
    const match = unclaimed.findIndex((row) => row.name === variable.name);
    const [previous] = match < 0 ? [] : unclaimed.splice(match, 1);
    return makeEnvironmentDraftRow(
      variable,
      previous?.id ?? `saved-env-${savedEnvironmentVariableRowId++}`,
    );
  });
}

function environmentValuesEqual(
  left: ProviderInstanceEnvironmentVariable["value"],
  right: ProviderInstanceEnvironmentVariable["value"],
): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  return left.provider === right.provider && left.reference === right.reference;
}

function providerEnvironmentsEqual(
  left: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  right: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
): boolean {
  return (
    left.length === right.length &&
    left.every((variable, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        variable.name === other.name &&
        environmentValuesEqual(variable.value, other.value) &&
        variable.sensitive === other.sensitive &&
        variable.valueRedacted === other.valueRedacted
      );
    })
  );
}

function readConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Preserve explicit empty arrays/objects; clearing a custom list differs from selecting driver defaults. */
function nextConfigBlobWithValue(
  config: unknown,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  base[key] = value;
  return base;
}

function deriveProviderModelsForDisplay(input: {
  readonly liveModels: ReadonlyArray<ServerProviderModel> | undefined;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
}): ReadonlyArray<ServerProviderModel> {
  const liveCustomModelsBySlug = new Map(
    Arr.filterMap(input.liveModels ?? [], (model) =>
      model.isCustom ? Result.succeed([model.slug, model] as const) : Result.failVoid,
    ),
  );
  const serverModels = input.liveModels?.filter((model) => !model.isCustom) ?? [];
  const serverSlugs = new Set(serverModels.map((model) => model.slug));
  const customModels = input.customModels.flatMap((entry) =>
    serverSlugs.has(entry.slug)
      ? []
      : [
          {
            slug: entry.slug,
            name: entry.name,
            isCustom: true,
            capabilities:
              entry.capabilities ?? liveCustomModelsBySlug.get(entry.slug)?.capabilities ?? null,
          },
        ],
  );
  return [...serverModels, ...customModels];
}

function ProviderAuthEmail(props: { readonly email: string | undefined }) {
  const gt = useGT();
  const email = props.email?.trim();
  if (!email) return null;

  return (
    <RedactedSensitiveText
      value={email}
      ariaLabel={gt`Toggle account email visibility`}
      revealTooltip={gt`Click to reveal email`}
      hideTooltip={gt`Click to hide email`}
      className="max-w-full truncate"
    />
  );
}

function readProviderEnvironmentVariable(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  name: string,
): ProviderInstanceEnvironmentVariable | undefined {
  return environment?.find((variable) => variable.name === name);
}

function providerEnvironmentWithoutNames(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  names: ReadonlySet<string>,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  return (environment ?? []).filter((variable) => !names.has(variable.name));
}

export function nextProviderEnvironmentWithFieldValue(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  value: string,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const trimmed = value.trim();
  const next: ProviderInstanceEnvironmentVariable[] = [];
  let found = false;

  for (const variable of environment ?? []) {
    if (variable.name !== field.name) {
      next.push(variable);
      continue;
    }
    found = true;
    if (trimmed.length > 0) {
      next.push({
        name: variable.name,
        value: trimmed,
        sensitive: field.sensitive ?? true,
      });
    }
  }

  if (!found && trimmed.length > 0) {
    next.push({
      name: field.name,
      value: trimmed,
      sensitive: field.sensitive ?? true,
    });
  }

  return next;
}

export function nextProviderEnvironmentWithFieldSecret(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  secret: SecretReference | undefined,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const others = providerEnvironmentWithoutNames(environment, new Set([field.name]));
  return secret === undefined
    ? others
    : [...others, { name: field.name, value: secret, sensitive: true }];
}

function ProviderEnvironmentFieldRow(props: {
  readonly field: ProviderEnvironmentField;
  readonly variable: ProviderInstanceEnvironmentVariable | undefined;
  readonly idPrefix: string;
  readonly readOnly: boolean;
  readonly onCommit: (field: ProviderEnvironmentField, value: string) => void;
  readonly onSecretChange: (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => void;
  readonly onRemove: (field: ProviderEnvironmentField) => void;
  readonly managedReason?: string | undefined;
  readonly secretSources: ReadonlyArray<SecretSource>;
  readonly environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const inputId = `${props.idPrefix}-environment-${props.field.name}`;
  const value = props.variable?.valueRedacted ? "" : (props.variable?.value ?? "");

  return (
    <SettingsRow
      title={<label htmlFor={inputId}>{props.field.label}</label>}
      description={props.field.description}
      managed={props.managedReason}
      control={
        <div
          inert={props.readOnly}
          aria-disabled={props.readOnly || undefined}
          className={cn(
            "flex w-full min-w-0 items-start gap-2 @min-[32rem]/settings-row:w-72",
            props.readOnly && "opacity-50 select-none",
          )}
        >
          {props.field.sensitive === false ? (
            <DraftInput
              dir="ltr"
              id={inputId}
              size="sm"
              className="min-w-0 flex-1"
              autoComplete="off"
              value={typeof value === "string" ? value : ""}
              onCommit={(next) => props.onCommit(props.field, next)}
              placeholder={props.field.placeholder}
              spellCheck={false}
            />
          ) : (
            <SecretSourceInput
              id={inputId}
              size="sm"
              className="min-w-0 flex-1"
              value={value}
              onCommit={(next) => props.onCommit(props.field, next)}
              placeholder={props.field.placeholder}
              configured={props.variable?.valueRedacted === true}
              spellCheck={false}
              aria-label={props.field.label}
              sources={props.secretSources}
              environmentId={props.environmentId}
              onSecretChange={(secret) => props.onSecretChange(props.field, secret)}
            />
          )}
          {props.variable ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              onClick={() => props.onRemove(props.field)}
              aria-label={gt`Clear ${{ field: props.field.label }}`}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

/** What keeps a row from being saved, said under its name once the person has left the field. */
function environmentNameProblem(
  variable: EnvironmentDraftRow,
  refused: string | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (refused !== undefined) return refused;
  if (variable.valueRedacted === true || !environmentRowBlocksPublish(variable)) return null;
  return variable.name.trim().length > 0
    ? gt`Not saved yet. Use letters, numbers and underscores, and start with a letter or underscore.`
    : gt`Not saved yet. Give this variable a name.`;
}

function EnvironmentVariableRow({
  variable,
  number,
  refused,
  secretSources,
  environmentId,
  onUpdate,
  onSecretChange,
  onRemove,
}: {
  readonly variable: EnvironmentDraftRow;
  readonly number: number;
  /** Why the last name typed here was turned down. */
  readonly refused: string | undefined;
  readonly secretSources: ReadonlyArray<SecretSource>;
  readonly environmentId: EnvironmentId | undefined;
  readonly onUpdate: (patch: Partial<Omit<EnvironmentDraftRow, "id">>) => void;
  readonly onSecretChange: (secret: SecretReference | undefined) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const problemId = useId();
  const [fixing, setFixing] = useState(false);
  const problem = fixing ? null : environmentNameProblem(variable, refused, gt);
  const valuePlaceholder = gt({ context: "placeholder for an environment variable value" })`value`;
  const valueLabel = gt`Environment variable value ${{ number }}`;
  const layout = (source: ReactNode, value: ReactNode) => (
    <li className="mh-set-agent-var">
      <div onBlur={() => setFixing(false)}>
        <span aria-hidden className="mh-set-agent-var-label">
          <T context="column of environment variables">Name</T>
        </span>
        <DraftInput
          size="sm"
          font="mono"
          value={variable.name}
          onInput={() => setFixing(true)}
          onCommit={(name) => onUpdate({ name: name.trim() })}
          disabled={variable.valueRedacted === true}
          placeholder={ENVIRONMENT_VARIABLE_NAME_PLACEHOLDER}
          spellCheck={false}
          aria-label={gt`Environment variable name ${{ number }}`}
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem === null ? undefined : problemId}
        />
      </div>
      <div className="mh-set-agent-var-value">
        <span aria-hidden className="mh-set-agent-var-label">
          <T context="column of environment variables">Value</T>
        </span>
        {source}
        {value}
      </div>
      <div className="mh-set-agent-var-end">
        {typeof variable.value === "string" ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                disabled={variable.valueRedacted === true}
                onClick={() => {
                  const sensitive = !variable.sensitive;
                  onUpdate({
                    sensitive,
                    ...(sensitive && variable.valueRedacted === undefined
                      ? {}
                      : { valueRedacted: sensitive ? variable.valueRedacted : false }),
                  });
                }}
                aria-pressed={variable.sensitive}
                aria-label={gt`Mark environment variable ${{ name: variable.name || number }} as sensitive`}
              >
                {variable.sensitive ? (
                  <LockIcon className="size-3.5" />
                ) : (
                  <LockOpenIcon className="size-3.5" />
                )}
              </Button>
            }
            label={variable.sensitive ? gt`Sensitive, stored separately` : gt`Plain text`}
          />
        ) : null}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-destructive"
          onClick={onRemove}
          aria-label={gt`Remove environment variable ${{ name: variable.name || number }}`}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      {problem === null ? null : (
        <p id={problemId} role="alert" className="mh-set-agent-problem">
          {problem}
        </p>
      )}
    </li>
  );
  if (!variable.sensitive) {
    return layout(
      null,
      <DraftInput
        size="sm"
        font="mono"
        className="min-w-0 flex-1"
        value={variable.valueRedacted || typeof variable.value !== "string" ? "" : variable.value}
        onCommit={(value) => onUpdate({ value })}
        autoComplete="off"
        placeholder={valuePlaceholder}
        spellCheck={false}
        aria-label={valueLabel}
      />,
    );
  }
  return (
    <SecretSourceInput
      size="sm"
      font="mono"
      className="min-w-0 flex-1"
      value={variable.valueRedacted ? "" : variable.value}
      onCommit={(value) => onUpdate({ value })}
      placeholder={valuePlaceholder}
      configured={variable.valueRedacted === true}
      spellCheck={false}
      aria-label={valueLabel}
      sources={secretSources}
      environmentId={environmentId}
      onSecretChange={onSecretChange}
    >
      {(parts) => layout(parts.source, parts.value)}
    </SecretSourceInput>
  );
}

export function ProviderEnvironmentSection(props: {
  readonly environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
  readonly onChange: (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) => void;
  /** Variables an administrator's policy pins: listed by name, never editable or removable. */
  readonly managed?: { readonly names: ReadonlySet<string>; readonly reason: string } | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
  readonly environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const [storedDraft, setDraft] = useState(() =>
    seedRowsDraft(props.environment, toEnvironmentDraftRows),
  );
  let draft = reconcileRowsDraft(
    storedDraft,
    props.environment,
    providerEnvironmentsEqual,
    (environment) => toEnvironmentDraftRows(environment, storedDraft.rows),
  );
  if (draft.rows !== storedDraft.rows) {
    // Keep rows the server never acknowledged, even across an external reseed.
    const acknowledged = new Set(storedDraft.seen.map((variable) => variable.name));
    const unpublished = storedDraft.rows.filter(
      (row) =>
        row.id.startsWith(DRAFT_ROW_ID_PREFIX) &&
        !acknowledged.has(row.name) &&
        !draft.rows.some((incoming) => incoming.name === row.name),
    );
    if (unpublished.length > 0) draft = { ...draft, rows: [...draft.rows, ...unpublished] };
  }
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;
  const [refusedId, setRefusedId] = useState<string | null>(null);
  const setRows = (nextRows: ReadonlyArray<EnvironmentDraftRow>) =>
    setDraft({ ...draft, rows: nextRows });

  const publishRows = (nextRows: ReadonlyArray<EnvironmentDraftRow>) => {
    const published: ProviderInstanceEnvironmentVariable[] = [];
    for (const row of nextRows) {
      if (environmentRowBlocksPublish(row)) return;
      const name = row.name.trim();
      if (!ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) continue;
      const { id: _id, ...rest } = row;
      published.push({ ...rest, name });
    }
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: published });
    props.onChange(published);
  };

  const updateVariable = (id: string, patch: Partial<Omit<EnvironmentDraftRow, "id">>) => {
    // A row named like a pinned variable renders as the policy's, with no way to edit or remove it.
    const refused = patch.name !== undefined && props.managed?.names.has(patch.name) === true;
    setRefusedId(refused ? id : null);
    if (refused) return;
    const nextRows = rows.map((row) =>
      row.id === id
        ? {
            ...row,
            ...patch,
            ...(patch.value !== undefined ? { valueRedacted: false } : {}),
          }
        : row,
    );
    setRows(nextRows);
    publishRows(nextRows);
  };

  const setVariableSecret = (id: string, secret: SecretReference | undefined) => {
    const nextRows = rows.map((row) => {
      if (row.id !== id) return row;
      const { valueRedacted: _valueRedacted, ...rest } = row;
      return { ...rest, value: secret ?? "" };
    });
    setRows(nextRows);
    publishRows(nextRows);
  };

  const removeVariable = (id: string) => {
    const nextRows = rows.filter((row) => row.id !== id);
    setRows(nextRows);
    publishRows(nextRows);
  };

  const addVariable = () =>
    setRows([
      ...rows,
      {
        id: nextEnvironmentVariableDraftId(),
        name: "",
        value: "",
        sensitive: true,
      },
    ]);

  return (
    <SettingsRow
      title={gt`Variables`}
      description={gt`API keys, base URLs and anything else this provider reads when it starts.`}
      control={
        <Button type="button" size="sm" variant="outline" onClick={addVariable}>
          <PlusIcon className="size-3" />
          <T>Add variable</T>
        </Button>
      }
    >
      {rows.length > 0 ? (
        <div className="mh-set-agent-vars">
          <div aria-hidden className="mh-set-agent-vars-head">
            <span>
              <T context="column of environment variables">Name</T>
            </span>
            <span>
              <T context="column of environment variables">Value</T>
            </span>
          </div>
          <ul>
            {rows.map((variable, index) =>
              props.managed?.names.has(variable.name) ? (
                <li key={variable.id} className="mh-set-agent-var" data-managed="">
                  <code>{variable.name}</code>
                  <span>{props.managed.reason}</span>
                </li>
              ) : (
                <EnvironmentVariableRow
                  key={variable.id}
                  variable={variable}
                  number={index + 1}
                  refused={refusedId === variable.id ? props.managed?.reason : undefined}
                  secretSources={props.secretSources ?? NO_SECRET_SOURCES}
                  environmentId={props.environmentId}
                  onUpdate={(patch) => updateVariable(variable.id, patch)}
                  onSecretChange={(secret) => setVariableSecret(variable.id, secret)}
                  onRemove={() => removeVariable(variable.id)}
                />
              ),
            )}
          </ul>
          <p className="mh-set-row-note">
            {rows.some((row) => row.valueRedacted === true)
              ? gt`Locked values are stored separately and never sent back to the app. Enter a new value to rename one or make it plain text.`
              : gt`Locked values are stored separately and never sent back to the app.`}
          </p>
        </div>
      ) : null}
    </SettingsRow>
  );
}

function ProjectOverrideInheritance({
  projectEnabled,
  deviceEnabled,
}: {
  readonly projectEnabled: boolean;
  readonly deviceEnabled: boolean;
}) {
  const gt = useGT();
  const layers = [
    {
      key: "project",
      label: gt({ context: "settings layer" })`Project`,
      enabled: projectEnabled,
      effective: true,
    },
    {
      key: "device",
      label: gt({ context: "settings layer" })`Device`,
      enabled: deviceEnabled,
      effective: false,
    },
  ];
  return (
    <Popover>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Overridden for this project. Show where this value comes from`}
              />
            }
          />
        }
        label={<T>Overridden for this project</T>}
      >
        <LayersIcon className="size-3 text-primary" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="md" padding="none">
        <ol role="list" className="px-3 py-2.5 text-sm">
          {layers.map((layer) => (
            <li
              key={layer.key}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1",
                layer.effective && "bg-foreground/[0.06]",
              )}
            >
              <span
                className={cn(
                  "min-w-0 truncate",
                  layer.effective ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {layer.label}
              </span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  layer.effective ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {layer.enabled
                  ? gt({ context: "setting state" })`On`
                  : gt({ context: "setting state" })`Off`}
                {layer.effective ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                ) : (
                  <span aria-hidden className="size-3.5 shrink-0" />
                )}
              </span>
            </li>
          ))}
        </ol>
      </PopoverPopup>
    </Popover>
  );
}

interface ProjectOverrideControl {
  readonly value: boolean | undefined;
  readonly effectiveEnabled: boolean;
  readonly onChange: (next: boolean) => void;
  readonly onReset: () => void;
}

/** The sections of one provider's page. */
export type ProviderAgentTab = "overview" | "models" | "runtime" | "sessions";

interface ProviderInstanceCardProps {
  readonly allowance?: ReactNode;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly driverOption: ProviderClientDefinition | undefined;
  readonly liveProvider: ServerProvider | undefined;
  readonly mode: "list" | "editor";
  /** A card of the quieter part of the list: muted while the provider is off. */
  readonly compact?: boolean | undefined;
  readonly selected?: boolean | undefined;
  /** Opens the provider's page, at a section when one is named; `name` focuses its display name. */
  readonly onSelect?: ((tab?: ProviderAgentTab, focus?: "name") => void) | undefined;
  /** The machine this provider runs on, as the list names it. */
  readonly environmentLabel?: string | undefined;
  readonly tab?: ProviderAgentTab | undefined;
  readonly onTabChange?: ((tab: ProviderAgentTab) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly canWriteSettings?: boolean;
  readonly onUpdate: (nextInstance: ProviderInstanceConfig) => Promise<boolean>;
  readonly isBuiltIn: boolean;
  readonly onDelete?: (() => void) | undefined;
  readonly onReset?: (() => void) | undefined;
  /** Resolves to whether the check finished. */
  readonly onCheckAgain?: (() => Promise<boolean>) | undefined;
  readonly isChecking?: boolean | undefined;
  readonly setup?: ReactNode;
  readonly runtime?: ReactNode;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => void;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
  readonly onRunUpdate?: (() => void) | undefined;
  readonly onInstallRecommended?: (() => void) | undefined;
  readonly isUpdating?: boolean | undefined;
  readonly onAcceptUrlAuth?: ((action: AcpRegistryUrlAuthAction) => void) | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
  readonly projectOverride?: ProjectOverrideControl | undefined;
  readonly acpProjects?:
    | ReadonlyArray<{
        readonly id: ProjectId;
        readonly title: string;
        readonly workspaceRoot: string;
      }>
    | undefined;
}

/** Badge words come from the provider packages in title case. */
export const PROVIDER_BADGE_TEXT: ReadonlyMap<string, string> = new Map([
  ["Early Access", msg("Early access")],
]);

const EMPTY_ACP_PROJECTS: NonNullable<ProviderInstanceCardProps["acpProjects"]> = [];
const NO_SECRET_SOURCES: ReadonlyArray<SecretSource> = [];
const NO_CUSTOM_MODELS: ReadonlyArray<CustomModelDefinition> = [];

/**
 * Every custom model save writes the whole list, so the next edit starts from the last list sent
 * until the config stream echoes it, which can land before or after the save's reply.
 */
function useCustomModelSaves(
  stored: ReadonlyArray<CustomModelDefinition>,
  save: (next: ReadonlyArray<CustomModelDefinition>) => Promise<boolean>,
) {
  const [saves, setSaves] = useState<ReadonlyArray<CustomModelSave>>([]);
  const storedKey = customModelsKey(stored);
  const [previousStoredKey, setPreviousStoredKey] = useState(storedKey);
  if (previousStoredKey !== storedKey) {
    setPreviousStoredKey(storedKey);
    // Unchanged contents can match a queued restore, so only a stream change can be an echo.
    setSaves((list) => pendingCustomModelSaves(list, storedKey));
  }
  const current = saves.at(-1)?.models ?? stored;
  const update = useStableCallback(async (next: ReadonlyArray<CustomModelDefinition>) => {
    const sent: CustomModelSave = { models: next, key: customModelsKey(next) };
    setSaves((list) => [...list, sent]);
    const saved = await save(next);
    setSaves((list) => settleCustomModelSave(list, sent, saved));
    return saved;
  });
  return [current, update] as const;
}

/** Config fields that decide the account; the rest are under Runtime or Advanced. */
const ACCOUNT_FIELD_KEYS = new Set([
  "allowApiKeyBilling",
  "authMethod",
  "apiKey",
  "goApiKey",
  "gcpProject",
  "gcpLocation",
]);
const ADVANCED_FIELD_KEYS = new Set([
  "launchArgs",
  "autoCompactWindow",
  "idleCompaction",
  "authMethodId",
]);
type ConfigFieldPart = "account" | "runtime" | "advanced";
const configFieldPart = (key: string): ConfigFieldPart =>
  ACCOUNT_FIELD_KEYS.has(key) ? "account" : ADVANCED_FIELD_KEYS.has(key) ? "advanced" : "runtime";

/** What the list row and the page both say about a provider. */
function useProviderAgent({
  instanceId,
  instance,
  isBuiltIn,
  driverOption,
  liveProvider,
  projectOverride,
  isUpdating = false,
  environmentId,
  onUpdate,
}: Pick<
  ProviderInstanceCardProps,
  | "instanceId"
  | "instance"
  | "isBuiltIn"
  | "driverOption"
  | "liveProvider"
  | "projectOverride"
  | "isUpdating"
  | "environmentId"
  | "onUpdate"
>) {
  const gt = useGT();
  const m = useMessages();
  const enabled = projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance);
  const effectiveProvider = liveProvider && { ...liveProvider, enabled };
  const statusKey = enabled ? getProviderStatusKey(effectiveProvider) : "disabled";
  const summary = enabled
    ? getProviderSummary(effectiveProvider, m)
    : { headline: gt({ context: "provider status" })`Off`, detail: null };
  const updateAdvisory = getProviderVersionAdvisoryPresentation(
    liveProvider?.versionAdvisory,
    liveProvider?.compatibilityAdvisory,
    enabled,
    m,
  );
  const reinstallCommand =
    enabled && !updateAdvisory ? getProviderReinstallCommand(liveProvider) : null;
  const isReinstall = reinstallCommand !== null;
  const versionAdvisory =
    updateAdvisory ??
    (isReinstall
      ? {
          title: gt`Reinstall needed`,
          detail: gt`This installation is missing files it needs to start. Reinstall it to fix it.`,
          updateCommand: reinstallCommand,
          emphasis: "strong" as const,
          targetVersion: null,
        }
      : null);
  const compatibility = enabled ? liveProvider?.compatibilityAdvisory?.status : undefined;
  const updateState = liveProvider?.updateState;
  const managedPolicy = useManagedPolicy(environmentId);
  const driverLabel = driverOption?.label ?? String(instance.driver);
  const displayName = instance.displayName?.trim() || driverLabel;
  const isLocalAcp = readConfigString(instance.config, "source") === "local";
  return {
    enabled,
    statusKey,
    summary,
    displayName,
    removeLabel: isBuiltIn
      ? gt`Remove setup for ${{ provider: displayName }}`
      : gt`Remove ${{ provider: displayName }}`,
    driverLabel,
    versionAdvisory,
    isReinstall,
    // Its driver is gone, so it can only be read or removed.
    isRetired: instance.driver === "grok",
    needsAttention: statusKey === "warning" || statusKey === "error",
    hasVersionWarning:
      isReinstall ||
      (compatibility !== undefined && compatibility !== "supported" && compatibility !== "unknown"),
    updateProgress: isUpdating
      ? ((updateState?.status === "queued" || updateState?.status === "running"
          ? updateState.message
          : null) ?? gt`Starting update`)
      : null,
    updateProblem:
      !isUpdating && (updateState?.status === "failed" || updateState?.status === "unchanged")
        ? updateState.message
        : null,
    driverKind: isProviderDriverKind(instance.driver) ? instance.driver : null,
    accentColor: normalizeProviderAccentColor(instance.accentColor),
    acpAgentId: isLocalAcp
      ? undefined
      : (readConfigString(instance.config, "agentId") ?? undefined),
    acpIconUrl: isLocalAcp
      ? undefined
      : (readConfigString(instance.config, "registryIconUrl") ?? undefined),
    instanceLocks: managedInstanceLocks(managedPolicy, instance.driver, m),
    // The policy refuses switching it on; switching it off stays the user's call.
    turnOnDenied:
      enabled || isManagedDriverAllowed(managedPolicy, instance.driver)
        ? undefined
        : disallowedProviderMessage(managedPolicy?.organization, driverLabel),
    statusId: `provider-instance-${instanceId}-status`,
    setEnabled: (value: boolean) => {
      if (projectOverride) projectOverride.onChange(value);
      else void onUpdate({ ...instance, enabled: value });
    },
  };
}

type ProviderAgent = ReturnType<typeof useProviderAgent>;

function ProviderAgentIcon({
  agent,
  instance,
  large = false,
}: {
  readonly agent: ProviderAgent;
  readonly instance: ProviderInstanceConfig;
  readonly large?: boolean;
}) {
  return (
    <ProviderInstanceIcon
      driverKind={agent.driverKind ?? instance.driver}
      displayName={agent.displayName}
      accentColor={agent.accentColor}
      acpRegistryAgentId={agent.acpAgentId}
      acpRegistryIconUrl={agent.acpIconUrl}
      showBadge={Boolean(agent.accentColor)}
      className={large ? "size-7" : "size-5"}
      iconClassName={large ? "size-6" : "size-4.5"}
      badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-3 min-w-3 px-0.5 text-5xs"
    />
  );
}

/** Unknown drivers stay read-only to preserve fork config. projectOverride switches affect only the
 * project, not instance.enabled. */
export function ProviderInstanceCard(props: ProviderInstanceCardProps) {
  return props.mode === "list" ? (
    <ProviderAgentListItem {...props} />
  ) : (
    <ProviderAgentPage {...props} />
  );
}

type ProviderStatusTone = "good" | "warn" | "bad" | "muted";

/** One status word with its icon and colour, so colour never carries the meaning alone. */
function providerStatusPresentation(
  agent: ProviderAgent,
  liveProvider: ServerProvider | undefined,
): { readonly Icon: typeof CircleCheckIcon; readonly tone: ProviderStatusTone } {
  if (!agent.enabled) return { Icon: PowerIcon, tone: "muted" };
  if (!liveProvider) return { Icon: Clock3Icon, tone: "muted" };
  if (!liveProvider.installed) return { Icon: CircleDashedIcon, tone: "muted" };
  switch (agent.statusKey) {
    case "ready":
      return { Icon: CircleCheckIcon, tone: "good" };
    case "error":
      return { Icon: CircleAlertIcon, tone: "bad" };
    case "warning":
      return { Icon: CircleAlertIcon, tone: "warn" };
    default:
      return { Icon: CircleDashedIcon, tone: "muted" };
  }
}

function ProviderStatusLabel({
  agent,
  liveProvider,
  id,
}: {
  readonly agent: ProviderAgent;
  readonly liveProvider: ServerProvider | undefined;
  readonly id?: string;
}) {
  const gt = useGT();
  const { Icon, tone } = providerStatusPresentation(agent, liveProvider);
  return (
    <span
      id={id}
      className="s2-b01-status"
      data-tone={agent.updateProgress ? "muted" : tone}
      aria-live="polite"
    >
      {agent.updateProgress ? (
        <Spinner tone="muted" />
      ) : (
        <Icon aria-hidden className="size-3.5 shrink-0" />
      )}
      <span className="s2-b01-elide">
        {agent.updateProgress
          ? gt`Updating: ${{ progress: agent.updateProgress }}`
          : agent.summary.headline}
      </span>
    </span>
  );
}

/** The card's overflow menu: every action the card's face has no room for. */
function ProviderCardMenu({
  agent,
  isUpdating,
  readOnly,
  canToggle,
  hasModels,
  onSelect,
  onReset,
  onDelete,
}: {
  readonly agent: ProviderAgent;
  readonly isUpdating: boolean;
  readonly readOnly: boolean;
  readonly canToggle: boolean;
  readonly hasModels: boolean;
  readonly onSelect: ProviderInstanceCardProps["onSelect"];
  readonly onReset: (() => void) | undefined;
  readonly onDelete: (() => void) | undefined;
}) {
  const gt = useGT();
  const { displayName, enabled } = agent;
  const turnOnBlocked = !enabled && agent.turnOnDenied !== undefined;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`More options for ${{ provider: displayName }}`}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => onSelect?.()}>
          <Settings2Icon aria-hidden />
          <T>Manage provider</T>
        </MenuItem>
        {hasModels ? (
          <MenuItem onClick={() => onSelect?.("models")}>
            <SlidersHorizontalIcon aria-hidden />
            <T>Manage models</T>
          </MenuItem>
        ) : null}
        {readOnly ? null : (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => onSelect?.("overview", "name")}>
              <PencilIcon aria-hidden />
              <T>Name and color</T>
            </MenuItem>
            <MenuItem
              disabled={!canToggle || turnOnBlocked}
              onClick={() => agent.setEnabled(!enabled)}
            >
              <PowerIcon aria-hidden />
              {enabled ? <T>Turn off</T> : <T>Turn on</T>}
            </MenuItem>
            {onReset ? (
              <MenuItem onClick={onReset} disabled={isUpdating}>
                <Undo2Icon aria-hidden />
                <T>Reset to default</T>
              </MenuItem>
            ) : null}
            {onDelete ? (
              <MenuItem variant="destructive" onClick={onDelete} disabled={isUpdating}>
                <Trash2Icon aria-hidden />
                {agent.removeLabel}
              </MenuItem>
            ) : null}
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

function ProviderAgentListItem(props: ProviderInstanceCardProps) {
  const { instance, selected = false, readOnly = false, canWriteSettings = true } = props;
  const { instanceId, onSelect, projectOverride, compact = false, liveProvider } = props;
  const { onCheckAgain, isChecking = false, isUpdating = false } = props;
  const gt = useGT();
  const m = useMessages();
  const agent = useProviderAgent(props);
  const { displayName, driverLabel, enabled, statusId, versionAdvisory } = agent;
  const canToggle =
    !agent.isRetired && !readOnly && (projectOverride === undefined || canWriteSettings);
  const onRunVersionAction = readOnly
    ? undefined
    : versionAdvisory?.targetVersion
      ? props.onInstallRecommended
      : props.onRunUpdate;
  const installed = liveProvider?.installed === true;
  const hiddenModels = new Set(props.hiddenModels);
  const modelCount = installed
    ? (liveProvider?.models.filter((model) => !hiddenModels.has(model.slug)).length ?? 0)
    : 0;
  const version = installed ? getProviderVersionLabel(liveProvider?.version) : undefined;
  const authLabel =
    enabled && liveProvider && liveProvider.auth.status !== "unknown"
      ? providerAuthLabel(liveProvider.auth, m)
      : undefined;
  const account = [displayName === driverLabel ? null : driverLabel, authLabel]
    .filter(Boolean)
    .join(" · ");
  const unauthenticated = enabled && installed && liveProvider?.auth.status === "unauthenticated";
  const action: { label: string; Icon: typeof ArrowRightIcon; run: () => void; busy?: boolean } =
    !enabled && canToggle && agent.turnOnDenied === undefined
      ? { label: gt`Turn on`, Icon: PowerIcon, run: () => agent.setEnabled(true) }
      : enabled && liveProvider && !installed
        ? { label: gt`Set up`, Icon: DownloadIcon, run: () => onSelect?.("overview") }
        : unauthenticated
          ? { label: gt`Sign in`, Icon: LogInIcon, run: () => onSelect?.("overview") }
          : enabled && agent.needsAttention && onCheckAgain
            ? {
                label: isChecking ? gt`Checking` : gt`Check again`,
                Icon: RotateCwIcon,
                run: () => void onCheckAgain(),
                busy: isChecking,
              }
            : { label: gt`Manage`, Icon: ArrowRightIcon, run: () => onSelect?.() };
  return (
    <li
      data-instance={instanceId}
      data-selected={selected ? "" : undefined}
      data-off={enabled ? undefined : ""}
      data-compact={compact && !enabled ? "" : undefined}
      className="s2-b01-card"
    >
      <div data-cq-account-identity="">
        <span className="s2-b01-logo">
          <ProviderAgentIcon agent={agent} instance={instance} large />
        </span>
        <h3 className="s2-b01-cardhead">
          <button
            type="button"
            className="s2-b01-cardname"
            onClick={() => onSelect?.()}
            aria-label={gt`Select ${{ provider: displayName }}`}
            aria-describedby={statusId}
          >
            <span className="s2-b01-cardtitle">
              {displayName}
              {agent.accentColor ? (
                <span
                  aria-hidden
                  className="s2-b01-accent"
                  style={{ background: agent.accentColor }}
                />
              ) : null}
            </span>
            <span className="s2-b01-account s2-b01-elide">
              {liveProvider && !installed && enabled
                ? gt`Set up on ${{ environment: props.environmentLabel ?? driverLabel }}`
                : account || driverLabel}
            </span>
          </button>
        </h3>
        {props.allowance}
      </div>
      <div className="s2-b01-cardtop flex-wrap">
        <ProviderStatusLabel agent={agent} liveProvider={liveProvider} id={statusId} />
        <span className="s2-b01-grow" />
        {projectOverride?.value !== undefined ? (
          <>
            <ProjectOverrideInheritance
              projectEnabled={projectOverride.value}
              deviceEnabled={resolveProviderInstanceEnabled(instance)}
            />
            <SettingResetButton
              ariaLabel={gt`Reset ${{ provider: displayName }} enablement to default`}
              tooltip={gt`Reset to the device setting`}
              disabled={readOnly || !canWriteSettings}
              onClick={projectOverride.onReset}
            />
          </>
        ) : null}
        {versionAdvisory ? (
          <ProviderVersionPopover
            agent={{ ...agent, versionAdvisory }}
            isUpdating={isUpdating}
            onRunVersionAction={onRunVersionAction}
            compact
          />
        ) : null}
        {!readOnly && props.onDelete ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                aria-label={agent.removeLabel}
                disabled={isUpdating}
                onClick={props.onDelete}
              >
                <Trash2Icon aria-hidden />
              </Button>
            }
            label={agent.removeLabel}
          />
        ) : null}
        <ProviderCardMenu
          agent={agent}
          isUpdating={isUpdating}
          readOnly={readOnly}
          canToggle={canToggle}
          hasModels={props.driverOption !== undefined}
          onSelect={onSelect}
          onReset={props.onReset}
          onDelete={props.onDelete}
        />
      </div>
      <footer className="s2-b01-cardfoot">
        <p className="s2-b01-meta">
          {installed && props.driverOption !== undefined ? (
            <button
              type="button"
              className="s2-b01-modellink"
              onClick={() => onSelect?.("models")}
              aria-label={gt`Manage models for ${{ provider: displayName }}`}
            >
              {gt`${plural(
                { count: modelCount },
                {
                  one: gtPart`${{ count: modelCount }} model`,
                  other: gtPart`${{ count: modelCount }} models`,
                },
              )}`}
            </button>
          ) : null}
          {version ? <span>{version}</span> : null}
          {props.driverOption?.badgeLabel ? (
            <span>
              {m(
                PROVIDER_BADGE_TEXT.get(props.driverOption.badgeLabel) ??
                  props.driverOption.badgeLabel,
              )}
            </span>
          ) : null}
        </p>
        <button
          type="button"
          className="s2-b01-action"
          data-forward={action.Icon === ArrowRightIcon ? "" : undefined}
          disabled={action.busy}
          aria-busy={action.busy || undefined}
          onClick={action.run}
        >
          {action.Icon === ArrowRightIcon ? null : <action.Icon aria-hidden className="size-3.5" />}
          {action.label}
          <span className="sr-only"> {displayName}</span>
          {action.Icon === ArrowRightIcon ? <action.Icon aria-hidden className="size-3.5" /> : null}
        </button>
      </footer>
    </li>
  );
}

type AgentWithVersionAdvisory = ProviderAgent & {
  readonly versionAdvisory: NonNullable<ProviderAgent["versionAdvisory"]>;
};

/** The one-click update and how it is going. */
function ProviderVersionUpdateAction({
  agent,
  isUpdating,
  stretch = false,
  onRun,
}: {
  readonly agent: AgentWithVersionAdvisory;
  readonly isUpdating: boolean;
  readonly stretch?: boolean;
  readonly onRun: () => void;
}) {
  const gt = useGT();
  const { isReinstall, updateProblem, updateProgress, versionAdvisory } = agent;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={stretch ? "w-full" : undefined}
        disabled={isUpdating}
        onClick={onRun}
      >
        {isUpdating ? <Spinner /> : <DownloadIcon />}
        {isUpdating
          ? gt`Updating`
          : versionAdvisory.targetVersion
            ? gt`Install ${{ version: getProviderVersionLabel(versionAdvisory.targetVersion) }}`
            : isReinstall
              ? gt`Reinstall`
              : gt`Update now`}
      </Button>
      {updateProgress || updateProblem ? (
        <p
          aria-live="polite"
          className={cn(
            "text-xs leading-snug wrap-anywhere",
            updateProblem ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {updateProgress ?? updateProblem}
        </p>
      ) : null}
    </>
  );
}

/** The version on offer, how to get it, and how that is going. */
function ProviderVersionPopover({
  agent,
  isUpdating,
  onRunVersionAction,
  compact = false,
}: {
  readonly agent: AgentWithVersionAdvisory;
  readonly isUpdating: boolean;
  readonly onRunVersionAction: (() => void) | undefined;
  /** The small chip on a card instead of a button. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { displayName, hasVersionWarning, updateProgress, versionAdvisory } = agent;
  const { updateCommand } = versionAdvisory;
  const title = updateProgress ? gt`Updating` : versionAdvisory.title;
  const { copyToClipboard } = useCopyToClipboard<{ providerName: string }>({
    onCopy: ({ providerName }) => {
      toastManager.add({
        type: "success",
        title: gt`${{ provider: providerName }} update command copied`,
        description: gt`Run it in a terminal when you are ready to update.`,
      });
    },
    onError: (error, { providerName }) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy ${{ provider: providerName }} update command`,
          description: thrownErrorMessage(error, m) ?? error.message,
        }),
      );
    },
  });
  const VersionIcon = hasVersionWarning ? AlertTriangleIcon : ArrowUpCircleIcon;
  return (
    <Popover>
      <PopoverTrigger
        render={
          compact ? (
            <button
              type="button"
              className="s2-b01-update"
              data-tone={versionAdvisory.emphasis === "strong" ? "warn" : undefined}
              aria-label={gt`${{ status: title }}, view details`}
            >
              {updateProgress ? (
                <Spinner tone="muted" />
              ) : hasVersionWarning ? (
                <AlertTriangleIcon aria-hidden className="size-3" />
              ) : (
                <ArrowUpIcon aria-hidden className="size-3" />
              )}
              {title}
            </button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant={versionAdvisory.emphasis === "strong" ? "warning-outline" : "outline"}
              aria-label={gt`${{ status: title }}, view details`}
            >
              {updateProgress ? <Spinner tone="muted" /> : <VersionIcon />}
              {title}
            </Button>
          )
        }
      />
      <PopoverPopup side="bottom" align="start" width="md" aria-label={versionAdvisory.title}>
        <div className="mh-set-agent-version">
          <p>
            <b>{versionAdvisory.title}</b>
            <span>{versionAdvisory.detail}</span>
          </p>
          {onRunVersionAction ? (
            <ProviderVersionUpdateAction
              agent={agent}
              isUpdating={isUpdating}
              stretch
              onRun={onRunVersionAction}
            />
          ) : null}
          {updateCommand ? (
            <div>
              <p>
                {onRunVersionAction ? (
                  <T>Or run this in a terminal</T>
                ) : (
                  <T>Run this in a terminal</T>
                )}
              </p>
              <div className="mh-set-agent-command">
                <code>{updateCommand}</code>
                <SharedTooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      onClick={() => copyToClipboard(updateCommand, { providerName: displayName })}
                      aria-label={gt`Copy update command`}
                    >
                      <CopyIcon className="size-3.5" />
                    </Button>
                  }
                  label={<T>Copy update command</T>}
                />
              </div>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Who a provider is signed in as, for one whose sign-in is not handled here. */
function ProviderSignInRow({ provider }: { readonly provider: ServerProvider }) {
  const gt = useGT();
  const signedIn = provider.auth.status === "authenticated";
  if (!provider.installed && !signedIn) return null;
  return (
    <SettingsRow
      title={gt`Sign-in`}
      description={
        signedIn && provider.auth.email?.trim() ? (
          <span>
            <T>
              Signed in as{" "}
              <Var>
                <ProviderAuthEmail email={provider.auth.email} />
              </Var>
            </T>
          </span>
        ) : signedIn ? (
          gt`Signed in.`
        ) : provider.auth.status === "unauthenticated" ? (
          gt`Not signed in. Sign in with this provider's own command line tool on this environment, then check again.`
        ) : (
          gt`This provider keeps its own sign-in, which is not checked here.`
        )
      }
    />
  );
}

function ProviderAgentPage(props: ProviderInstanceCardProps) {
  const { acpProjects = EMPTY_ACP_PROJECTS, driverOption, environmentId, instance } = props;
  const { instanceId, isUpdating = false, liveProvider, onCheckAgain, onDelete } = props;
  const { onAcceptUrlAuth, onInstallRecommended, onReset, onRunUpdate, onUpdate } = props;
  const { canWriteSettings = true, projectOverride, readOnly = false, runtime } = props;
  const { secretSources = NO_SECRET_SOURCES, setup } = props;
  const gt = useGT();
  const m = useMessages();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const agent = useProviderAgent(props);
  const { displayName, enabled, instanceLocks, summary, versionAdvisory } = agent;
  const version = getProviderVersionLabel(liveProvider?.version)?.replace(/^v(?=\d)/, "");
  const restartNotice =
    enabled && !isUpdating && liveProvider ? getProviderRestartNotice(liveProvider) : null;
  const onRunVersionAction = readOnly
    ? undefined
    : versionAdvisory?.targetVersion
      ? onInstallRecommended
      : onRunUpdate;
  const urlAuthAction = liveProvider?.auth.action;
  // The plan or sign-in method, whichever part of the page handles the sign-in.
  const authLabel =
    enabled && liveProvider && liveProvider.auth.status !== "unknown"
      ? providerAuthLabel(liveProvider.auth, m)
      : undefined;

  const storedCustomModels =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>).customModels
      : undefined;
  const [customModels, updateCustomModels] = useCustomModelSaves(
    instance.driver === "antigravity"
      ? NO_CUSTOM_MODELS
      : readCustomModelEntries(storedCustomModels),
    (next) => {
      const nextConfig = nextConfigBlobWithValue(
        instance.config,
        "customModels",
        next.map(toCustomModelSetting),
      );
      const { config: _omit, ...rest } = instance;
      return onUpdate({ ...rest, config: nextConfig } as ProviderInstanceConfig);
    },
  );
  const modelsForDisplay = deriveProviderModelsForDisplay({
    liveModels: liveProvider?.models,
    customModels,
  });
  const updateDisplayName = (value: string) => {
    const trimmed = value.trim();
    const { displayName: _omit, ...rest } = instance;
    void onUpdate(
      trimmed.length > 0
        ? ({ ...rest, displayName: trimmed } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  // An answer given anywhere can be taken back here, also for a provider that only reads limits.
  const readsUsage =
    instance.usageAccess !== undefined ||
    liveProvider?.usageLimits?.needsUsageAccess === true ||
    Object.values(PROVIDER_PRESENTATION).some(
      (presentation) => presentation.driverKind === instance.driver,
    );
  const updateUsageAccess = (allowed: boolean) =>
    onUpdate({ ...instance, usageAccess: allowed ? "allowed" : "denied" });

  const updateAccentColor = (value: string) => {
    const normalized = normalizeProviderAccentColor(value);
    const { accentColor: _omit, ...rest } = instance;
    void onUpdate(
      normalized
        ? ({ ...rest, accentColor: normalized } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  const updateConfig = (nextConfig: Record<string, unknown> | undefined) => {
    const { config: _omit, ...rest } = instance;
    void onUpdate(
      nextConfig !== undefined
        ? ({ ...rest, config: nextConfig } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  const updateEnvironment = (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) => {
    const cleaned = environment.filter((variable) => variable.name.trim().length > 0);
    const { environment: _omit, ...rest } = instance;
    void onUpdate(
      cleaned.length > 0
        ? ({ ...rest, environment: cleaned } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };
  const environmentFields = driverOption?.environmentFields ?? [];
  const environmentFieldNames = new Set(environmentFields.map((field) => field.name));
  const genericEnvironment = providerEnvironmentWithoutNames(
    instance.environment,
    environmentFieldNames,
  );
  const updateGenericEnvironment = (
    environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  ) => {
    const dedicatedEnvironment = (instance.environment ?? []).filter((variable) =>
      environmentFieldNames.has(variable.name),
    );
    updateEnvironment([...dedicatedEnvironment, ...environment]);
  };
  const updateEnvironmentField = (field: ProviderEnvironmentField, value: string) => {
    updateEnvironment(nextProviderEnvironmentWithFieldValue(instance.environment, field, value));
  };
  const updateEnvironmentFieldSecret = (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => {
    updateEnvironment(nextProviderEnvironmentWithFieldSecret(instance.environment, field, secret));
  };
  const removeEnvironmentField = (field: ProviderEnvironmentField) => {
    updateEnvironment(providerEnvironmentWithoutNames(instance.environment, new Set([field.name])));
  };

  const configParts = new Set(
    driverOption
      ? deriveProviderSettingsFields(driverOption, instance.config ?? {}, m).map((field) =>
          configFieldPart(field.key),
        )
      : [],
  );
  const configFields = (part: ConfigFieldPart) =>
    driverOption && configParts.has(part) ? (
      <ProviderSettingsForm
        definition={driverOption}
        value={instance.config}
        idPrefix={`provider-instance-${instanceId}`}
        onChange={updateConfig}
        managed={instanceLocks && { keys: instanceLocks.configKeys, reason: instanceLocks.reason }}
        environmentId={environmentId}
        include={(key) => configFieldPart(key) === part}
      />
    ) : null;
  const lockedWhenReadOnly = (children: ReactNode) => (
    <div
      inert={readOnly}
      aria-disabled={readOnly || undefined}
      className={cn("w-full min-w-0", readOnly && "opacity-50 select-none")}
    >
      {children}
    </div>
  );
  const setupGuide = providerSetupGuide(instance.driver);
  // A managed runtime keeps its own settings, so only its facts are shown.
  const usesManagedRuntime = runtime !== undefined && runtime !== null;
  const hasRuntimePart = usesManagedRuntime || !driverOption || configParts.has("runtime");
  const hasSessions = managesAcpSessions(liveProvider);

  const tabsId = useId();
  const tabs: ReadonlyArray<readonly [ProviderAgentTab, string]> = [
    ["overview", gt({ context: "section of a provider's page" })`Overview`],
    ...(driverOption !== undefined ? [["models", gt`Models`] as const] : []),
    ["runtime", gt`Runtime`],
    ...(environmentId !== undefined && hasSessions ? [["sessions", gt`Sessions`] as const] : []),
  ];
  const [localTab, setLocalTab] = useState<ProviderAgentTab>("overview");
  const requestedTab = props.tab ?? localTab;
  const activeTab = tabs.some(([key]) => key === requestedTab) ? requestedTab : "overview";
  const tabRefs = useRef(new Map<ProviderAgentTab, HTMLButtonElement>());
  const chooseTab = (next: ProviderAgentTab, focus = false) => {
    setLocalTab(next);
    props.onTabChange?.(next);
    if (focus) tabRefs.current.get(next)?.focus();
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex(([key]) => key === activeTab);
    const moves: Record<string, number> = {
      ArrowLeft: (at + tabs.length - 1) % tabs.length,
      ArrowRight: (at + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const next = tabs[moves[event.key] ?? -1];
    if (!next) return;
    event.preventDefault();
    chooseTab(next[0], true);
  };
  const fact = (label: ReactNode, value: ReactNode) => (
    <div className="s2-b01-kv">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  const installed = liveProvider?.installed === true;

  const goKeyId = `provider-instance-${instanceId}-goApiKey`;
  const showGoKey = () => {
    flushSync(() => chooseTab("overview"));
    const input = document.getElementById(goKeyId);
    const target =
      input ??
      document.querySelector<HTMLElement>(`label[for="${CSS.escape(goKeyId)}"]`) ??
      document.getElementById(`${tabsId}-account-settings`);
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  };

  const signInId = `provider-instance-${instanceId}-sign-in`;
  const canSignIn =
    setup != null &&
    !readOnly &&
    enabled &&
    installed &&
    liveProvider.auth.status === "unauthenticated" &&
    liveProvider.setup?.canAuthenticate === true;
  const showSignIn = () => {
    flushSync(() => chooseTab("overview"));
    const row =
      document.getElementById(signInId) ?? document.getElementById(`${tabsId}-account-settings`);
    const target = row?.querySelector<HTMLElement>("button:not(:disabled)") ?? row;
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  };

  const overview = (
    <>
      <div className="s2-b01-cols">
        <section className="s2-b01-box" aria-labelledby={`${tabsId}-account`}>
          <h3 id={`${tabsId}-account`}>
            <T>Account</T>
          </h3>
          <dl>
            {fact(gt`Status`, summary.headline)}
            {authLabel ? fact(gt`Plan`, authLabel) : null}
            {fact(gt`Instance ID`, <code>{instanceId}</code>)}
          </dl>
        </section>
        <section className="s2-b01-box" aria-labelledby={`${tabsId}-machine`}>
          <h3 id={`${tabsId}-machine`}>
            <T>On this machine</T>
          </h3>
          <dl>
            {props.environmentLabel ? fact(gt`Machine`, props.environmentLabel) : null}
            {fact(gt`Driver`, agent.driverLabel)}
            {fact(
              gt`Version`,
              version ??
                (installed
                  ? gt`Unknown`
                  : gt({ context: "provider status, CLI is missing" })`Not installed`),
            )}
          </dl>
          {versionAdvisory && onRunVersionAction ? (
            <div className="s2-b01-rowline">
              <ProviderVersionUpdateAction
                agent={{ ...agent, versionAdvisory }}
                isUpdating={isUpdating}
                onRun={onRunVersionAction}
              />
            </div>
          ) : null}
          {enabled && liveProvider && onCheckAgain ? (
            <div className="s2-b01-boxactions">
              <Button
                size="sm"
                variant="ghost-muted"
                aria-busy={props.isChecking}
                disabled={props.isChecking}
                onClick={() => void onCheckAgain()}
              >
                <RotateCwIcon aria-hidden />
                {props.isChecking ? gt`Checking` : gt`Check again`}
              </Button>
            </div>
          ) : null}
        </section>
      </div>

      <ProviderAgentPart id={`${tabsId}-account-settings`} title={gt`Account settings`}>
        {setup ?? (enabled && liveProvider ? <ProviderSignInRow provider={liveProvider} /> : null)}
        {environmentFields.map((field) => (
          <ProviderEnvironmentFieldRow
            key={field.name}
            field={field}
            variable={readProviderEnvironmentVariable(instance.environment, field.name)}
            idPrefix={`provider-instance-${instanceId}`}
            readOnly={readOnly}
            onCommit={updateEnvironmentField}
            onSecretChange={updateEnvironmentFieldSecret}
            onRemove={removeEnvironmentField}
            managedReason={
              instanceLocks?.wholeEnvironment || instanceLocks?.environmentNames.has(field.name)
                ? instanceLocks.reason
                : undefined
            }
            secretSources={secretSources}
            environmentId={environmentId}
          />
        ))}
        {setupGuide ? (
          <SettingsRow
            title={gt({ context: "who is charged for a provider's conversations" })`Billing`}
            description={m(billingText(setupGuide, instance.config, liveProvider?.auth))}
          />
        ) : null}
        {configParts.has("account") ? (
          <SettingsGroup inert={readOnly} aria-disabled={readOnly || undefined}>
            {configFields("account")}
          </SettingsGroup>
        ) : null}
        <SettingsRow
          title={
            <label htmlFor={`provider-instance-${instanceId}-display-name`}>
              <T>Display name</T>
            </label>
          }
          description={
            containsSignInAddress(instance.displayName ?? "")
              ? gt`The model picker hides email addresses. Use a nickname, such as Work or Personal.`
              : gt`What this provider is called in lists and in the model picker.`
          }
          control={lockedWhenReadOnly(
            <DraftInput
              id={`provider-instance-${instanceId}-display-name`}
              dir="auto"
              size="sm"
              className="w-full @min-[32rem]/settings-row:w-72"
              value={instance.displayName ?? ""}
              onCommit={updateDisplayName}
              placeholder={driverOption?.label ?? gt`Provider name`}
              spellCheck={false}
            />,
          )}
        />
        <SettingsRow
          title={gt`Accent color`}
          description={gt`Tells this provider apart from others that share its icon.`}
          control={lockedWhenReadOnly(
            <ProviderAccentColorPicker
              layout="inline"
              displayName={displayName}
              value={agent.accentColor}
              onCommit={updateAccentColor}
            />,
          )}
        />
      </ProviderAgentPart>

      {enabled && liveProvider?.featureSupport?.length ? (
        <ProviderFeatureSupport features={liveProvider.featureSupport} />
      ) : null}

      {props.isBuiltIn ? (
        <div className="s2-b01-rowline">
          {onReset ? (
            <Button size="sm" variant="outline" disabled={readOnly || isUpdating} onClick={onReset}>
              <Undo2Icon aria-hidden />
              <T>Reset to default</T>
            </Button>
          ) : null}
          <small className="s2-b01-note">
            <T>Built-in provider</T>
          </small>
        </div>
      ) : null}
    </>
  );

  const models =
    driverOption !== undefined ? (
      <ProviderAgentPart
        title={gt`Models`}
        note={gt`Choose what the model picker offers. Saved on this environment, so every device that connects to it sees the same list.`}
        divided={false}
      >
        <ProviderModelsSection
          canManageCustomModels={!readOnly}
          canWritePreferences={canWriteSettings}
          instanceId={instanceId}
          driverKind={agent.driverKind}
          models={modelsForDisplay}
          customModels={customModels}
          hiddenModels={props.hiddenModels}
          favoriteModels={props.favoriteModels}
          modelOrder={props.modelOrder}
          onChange={updateCustomModels}
          onHiddenModelsChange={props.onHiddenModelsChange}
          onFavoriteModelsChange={props.onFavoriteModelsChange}
          onToggleFavorite={props.onToggleFavorite}
          onModelOrderChange={props.onModelOrderChange}
        />
      </ProviderAgentPart>
    ) : null;

  const runtimePanel = (
    <>
      {hasRuntimePart ? (
        <ProviderAgentPart
          id={`provider-instance-${instanceId}-runtime`}
          title={gt`Runtime`}
          locked={readOnly}
        >
          {usesManagedRuntime ? (
            runtime
          ) : driverOption ? (
            configFields("runtime")
          ) : (
            <SettingsRow
              title={gt`Driver`}
              description={
                (agent.isRetired ? liveProvider?.unavailableReason : undefined) ?? (
                  <span>
                    <T>
                      This provider uses{" "}
                      <code className="text-foreground">
                        <Var>{String(instance.driver)}</Var>
                      </code>
                      , which this build does not include. Its settings are kept as they are.
                    </T>
                  </span>
                )
              }
            />
          )}
        </ProviderAgentPart>
      ) : null}

      <ProviderAgentPart
        title={gt({ context: "environment variables of a provider" })`Environment`}
        locked={readOnly || instanceLocks?.wholeEnvironment}
        notice={
          instanceLocks?.wholeEnvironment ? (
            <div className="mh-set-notice">
              <ManagedNotice>{instanceLocks.reason}</ManagedNotice>
            </div>
          ) : null
        }
      >
        <ProviderEnvironmentSection
          environment={genericEnvironment}
          onChange={updateGenericEnvironment}
          secretSources={secretSources}
          environmentId={environmentId}
          managed={
            instanceLocks && {
              names: instanceLocks.environmentNames,
              reason: instanceLocks.reason,
            }
          }
        />
      </ProviderAgentPart>

      {!usesManagedRuntime && configParts.has("advanced") ? (
        <ProviderAgentFoldedPart title={gt`Advanced`} locked={readOnly}>
          {configFields("advanced")}
        </ProviderAgentFoldedPart>
      ) : null}
    </>
  );

  const sessions =
    environmentId !== undefined && liveProvider && hasSessions ? (
      <AcpSessionManagementSection
        environmentId={environmentId}
        instanceId={instanceId}
        provider={liveProvider}
        projects={acpProjects}
        readOnly={readOnly}
      />
    ) : null;

  return (
    <div className="s2-b01-page mh-set-agent-page">
      <header className="s2-b01-detailhead">
        <ProviderAgentIcon agent={agent} instance={instance} large />
        <div className="s2-b01-grow">
          <h2 ref={headingRef} tabIndex={-1}>
            {displayName}
          </h2>
          <p className="s2-b01-facts">
            <ProviderStatusLabel agent={agent} liveProvider={liveProvider} />
            {version ? (
              <span>
                <T>
                  Version <Var>{version}</Var>
                </T>
              </span>
            ) : null}
            {driverOption?.badgeLabel ? (
              <span>
                {m(PROVIDER_BADGE_TEXT.get(driverOption.badgeLabel) ?? driverOption.badgeLabel)}
              </span>
            ) : null}
          </p>
        </div>
        <div className="s2-b01-detailactions">
          {onDelete && !readOnly ? (
            <Button
              type="button"
              size="sm"
              variant="ghost-destructive"
              disabled={isUpdating}
              aria-label={agent.removeLabel}
              onClick={onDelete}
            >
              <Trash2Icon aria-hidden />
              {props.isBuiltIn ? <T>Remove setup</T> : <T>Remove</T>}
            </Button>
          ) : null}
          {versionAdvisory ? (
            <ProviderVersionPopover
              agent={{ ...agent, versionAdvisory }}
              isUpdating={isUpdating}
              onRunVersionAction={onRunVersionAction}
            />
          ) : null}
          {projectOverride?.value !== undefined ? (
            <>
              <ProjectOverrideInheritance
                projectEnabled={projectOverride.value}
                deviceEnabled={resolveProviderInstanceEnabled(instance)}
              />
              <SettingResetButton
                ariaLabel={gt`Reset ${{ provider: displayName }} enablement to default`}
                tooltip={gt`Reset to the device setting`}
                disabled={readOnly || !canWriteSettings}
                onClick={projectOverride.onReset}
              />
            </>
          ) : null}
          <span className="s2-b01-togglepair">
            <span aria-hidden>
              {enabled
                ? gt({ context: "setting state" })`On`
                : gt({ context: "setting state" })`Off`}
            </span>
            <ManagedControl reason={agent.turnOnDenied}>
              <Switch
                checked={enabled}
                disabled={
                  agent.isRetired ||
                  readOnly ||
                  (projectOverride !== undefined && !canWriteSettings)
                }
                onCheckedChange={(checked) => {
                  headingRef.current?.focus();
                  agent.setEnabled(Boolean(checked));
                }}
                aria-label={gt`Enable ${{ provider: displayName }}`}
              />
            </ManagedControl>
          </span>
        </div>
      </header>
      {readsUsage ? (
        <SettingsRow
          title={gt`Usage access`}
          description={<UsageAccessReads driver={instance.driver} />}
          control={
            <Switch
              checked={instance.usageAccess === "allowed"}
              disabled={readOnly}
              onCheckedChange={(checked) => updateUsageAccess(Boolean(checked))}
              aria-label={gt`Usage access for ${{ provider: displayName }}`}
            />
          }
        />
      ) : null}
      {instance.driver === "opencode" && environmentId && configParts.has("account") ? (
        <div className="s2-b01-message" data-cq-go-key="" data-tone="muted">
          <T>Manage your OpenCode Go API key in Account settings.</T>
          <Button size="sm" variant="outline" onClick={showGoKey}>
            <T>OpenCode Go API key</T>
          </Button>
        </div>
      ) : null}
      <ProviderStatusNotice
        provider={liveProvider}
        detail={summary.detail}
        needsAttention={agent.needsAttention && liveProvider !== undefined}
        authTarget={environmentId ? { environmentId, input: { instanceId } } : null}
        isChecking={props.isChecking === true}
        onCheckAgain={enabled ? onCheckAgain : undefined}
        onSignIn={canSignIn ? showSignIn : undefined}
      />
      {restartNotice ? (
        <p className="s2-b01-message" data-tone="muted" aria-live="polite">
          {restartNotice}
        </p>
      ) : null}
      {urlAuthAction && onAcceptUrlAuth ? (
        <div className="mh-set-notice">
          <p>
            {urlAuthAction.message}
            <code>{urlAuthAction.url}</code>
          </p>
          <div>
            <Button
              render={
                <a
                  href={urlAuthAction.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => onAcceptUrlAuth(urlAuthAction)}
                />
              }
              size="sm"
              variant="outline"
              disabled={readOnly}
            >
              <ExternalLinkIcon />
              <T>Continue authentication</T>
            </Button>
          </div>
        </div>
      ) : null}

      <div
        role="tablist"
        aria-label={gt`Provider sections`}
        className="s2-b01-tabs"
        onKeyDown={onTabKeyDown}
      >
        {tabs.map(([key, label]) => (
          <button
            key={key}
            ref={(element) => {
              if (element) tabRefs.current.set(key, element);
              else tabRefs.current.delete(key);
            }}
            type="button"
            role="tab"
            id={`${tabsId}-${key}`}
            aria-selected={activeTab === key}
            aria-controls={`${tabsId}-panel`}
            tabIndex={activeTab === key ? 0 : -1}
            onClick={() => chooseTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${tabsId}-panel`}
        aria-labelledby={`${tabsId}-${activeTab}`}
        className="s2-b01-tabbody"
      >
        {activeTab === "models"
          ? models
          : activeTab === "runtime"
            ? runtimePanel
            : activeTab === "sessions"
              ? sessions
              : overview}
      </div>
    </div>
  );
}
