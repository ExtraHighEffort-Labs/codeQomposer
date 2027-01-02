import type { roleDraftProblems, RolePatch } from "@t3tools/client-runtime/state/role-cards";
import {
  type EnvironmentId,
  knowledgeRoleNoteId,
  type ProjectId,
  type ProjectRole,
  ROLE_INSTRUCTIONS_LIMIT,
  ROLE_MCP_SERVER_LIMIT,
  type RoleCardDraft,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, EyeIcon, FileTextIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { useFeatures } from "~/state/features";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { resolveRuntimeModeOptions, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { RoleAvatarPicker } from "./RoleAvatarPicker";
import { RoleModelPicker } from "./RoleModelPicker";

type PermissionMode = RoleCardDraft["permissionMode"];

// As tall as the Label beside it, which is larger on a phone.
const fieldLabel = "text-base/4.5 font-medium sm:text-sm/4";
const hint = "text-xs text-muted-foreground";
const choice =
  "flex min-h-8 cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-11 has-data-disabled:cursor-default has-data-disabled:text-muted-foreground";

export const WORKSPACE_LABELS: Record<RoleCardDraft["workspaceMode"], string> = {
  code: msg("Code"),
  design: msg("Design"),
  swarm: msg("Swarm"),
};

function useRolePermissions(environmentId: EnvironmentId, readOnlyRefusal: string | undefined) {
  const gt = useGT();
  const m = useMessages();
  const managedPolicy = useManagedPolicy(environmentId);
  return [
    {
      mode: "read-only" as PermissionMode,
      label: gt`Read-only`,
      description: gt`Look at the project without changing it.`,
      icon: EyeIcon,
      disabledReason: readOnlyRefusal,
    },
    ...resolveRuntimeModeOptions(runtimeModeOptions, managedPolicy, m).map((option) => ({
      ...option,
      mode: option.mode as PermissionMode,
      disabledReason: option.disabledReason,
    })),
  ];
}

export function RolePermissionSelect({
  environmentId,
  value,
  disabled,
  size = "default",
  readOnlyRefusal,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: PermissionMode;
  readonly disabled: boolean;
  readonly size?: "default" | "sm";
  /** Why Read-only can't be chosen now. */
  readonly readOnlyRefusal?: string | undefined;
  readonly onChange: (mode: PermissionMode) => void;
}) {
  const gt = useGT();
  const options = useRolePermissions(environmentId, readOnlyRefusal);
  const selected = options.find((option) => option.mode === value);
  const Icon = selected?.icon;
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(mode) => {
        if (mode !== null && mode !== value) onChange(mode);
      }}
    >
      <SelectTrigger size={size} aria-label={gt`Permissions`}>
        <span className="flex min-w-0 items-center gap-2">
          {Icon && <Icon aria-hidden="true" />}
          <SelectValue>{() => selected?.label ?? value}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map(({ mode, label, description, icon: OptionIcon, disabledReason }) => (
          <SelectItem key={mode} value={mode} disabled={disabledReason !== undefined}>
            <span className="flex min-w-0 items-center gap-2.5 py-0.5">
              <OptionIcon aria-hidden="true" />
              <span className="min-w-0">
                <span className="block">{label}</span>
                <span className="block text-xs text-muted-foreground">
                  {disabledReason ?? description}
                </span>
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function FieldError({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-destructive-foreground">
      {children}
    </p>
  );
}

export function RoleGuidanceStatus({
  role,
  editing = false,
}: {
  readonly role: ProjectRole;
  readonly editing?: boolean;
}) {
  const gt = useGT();
  if (!role.guidanceStatus) return null;
  return (
    <p role="status" className="text-xs text-warning-foreground">
      {role.guidanceStatus === "missing"
        ? editing
          ? gt`The role file is missing. The saved instructions are in use. Save the role to recreate the file.`
          : gt`The role file is missing. The saved instructions are in use.`
        : role.guidanceStatus === "invalid"
          ? gt`The role file is invalid. The saved instructions are in use. Check that the file contains 1 to 4,000 characters of text.`
          : gt`The role file couldn't be read. The saved instructions are in use.`}
    </p>
  );
}

function RoleSegments<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{ value: Value; label: string }>;
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}) {
  const labelId = useId();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <span id={labelId} className={fieldLabel}>
        {label}
      </span>
      <ToggleGroup
        size="sm"
        className="w-full *:flex-1"
        aria-labelledby={labelId}
        disabled={disabled}
        value={[value]}
        onValueChange={([next]) => {
          const option = options.find((item) => item.value === next);
          if (option && option.value !== value) onChange(option.value);
        }}
      >
        {options.map((item) => (
          <Toggle key={item.value} value={item.value}>
            {item.label}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}

function McpServerChoices({
  environmentId,
  projectId,
  allowed,
  readOnly,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly allowed: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly onChange: (allowed: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const shared = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
  );
  const own = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: { projectId } }),
  );
  const known = new Set<string>([
    ...(shared.data?.servers ?? []).map((server) => server.name),
    // An older server ignores the project and lists the environment's servers again.
    ...(own.data?.projectId === projectId ? own.data.servers : []).map((server) => server.name),
  ]);
  const names = [...new Set<string>([...known, ...allowed])].toSorted((left, right) =>
    left.localeCompare(right),
  );
  const loaded = shared.data !== null && own.data !== null;
  const error = shared.error ?? own.error;
  const atLimit = allowed.length >= ROLE_MCP_SERVER_LIMIT;
  return (
    <div className="grid grid-cols-1 gap-1">
      {atLimit && (
        <p role="status" className={hint}>
          {gt`You can choose up to ${{ limit: ROLE_MCP_SERVER_LIMIT }} servers. Uncheck one to choose another.`}
        </p>
      )}
      {names.map((name) => (
        <label key={name} className={choice}>
          <Checkbox
            checked={allowed.includes(name)}
            disabled={atLimit && !allowed.includes(name)}
            readOnly={readOnly}
            onCheckedChange={(checked) =>
              onChange(
                checked ? [...allowed, name] : allowed.filter((candidate) => candidate !== name),
              )
            }
          />
          <span className="min-w-0 wrap-anywhere">
            <bdi>{name}</bdi>
            {loaded && !known.has(name) && (
              <span className={hint}>
                {" · "}
                {gt`Not set up`}
              </span>
            )}
          </span>
        </label>
      ))}
      {error ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : !loaded ? (
        <p role="status" className={hint}>{gt`Loading tool servers…`}</p>
      ) : names.length === 0 ? (
        <p className={hint}>{gt`No tool servers yet. Add them in Settings → Tools.`}</p>
      ) : (
        allowed.length === 0 && (
          <p className={hint}>{gt`With none checked, this role gets no tool servers.`}</p>
        )
      )}
    </div>
  );
}

export function RoleFields({
  environmentId,
  projectId,
  canChooseAvatar,
  draft,
  invalid,
  readOnly,
  creating,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly canChooseAvatar: boolean;
  readonly draft: RoleCardDraft;
  readonly invalid: ReturnType<typeof roleDraftProblems> | null;
  readonly readOnly: boolean;
  readonly creating: boolean;
  readonly onChange: (patch: RolePatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const features = useFeatures(environmentId);
  // A mode whose feature was turned off stays listed while the role uses it.
  const workspaces = (["code", "design", "swarm"] as const).filter(
    (mode) => mode === "code" || mode === draft.workspaceMode || features[mode],
  );
  const permission = useRolePermissions(environmentId, undefined).find(
    ({ mode }) => mode === draft.permissionMode,
  );
  const { allowedMcpServers } = draft;
  const path = draft.slug ? knowledgeRoleNoteId(draft.slug) : null;
  const nameError = invalid?.name
    ? gt`Enter a name.`
    : invalid?.shortLabel
      ? gt`Include a letter or number in the name.`
      : null;
  const showCount = draft.instructions.length >= ROLE_INSTRUCTIONS_LIMIT * 0.9;
  const noServers = draft.permissionMode === "read-only";
  const tools =
    noServers || allowedMcpServers?.length === 0
      ? gt`No servers`
      : allowedMcpServers
        ? gt`Selected servers`
        : gt`All servers`;
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <Label htmlFor={`${id}-name`}>
            {canChooseAvatar ? gt`Role name & avatar` : gt`Role name`}
          </Label>
          {canChooseAvatar && <span className={hint}>{gt`Use the icon to pick an avatar`}</span>}
        </div>
        <div className="flex min-w-0 items-center gap-2.5">
          <RoleAvatarPicker
            role={draft}
            canChoose={canChooseAvatar}
            disabled={readOnly}
            onChange={(avatar) => onChange({ avatar })}
          />
          <div className="min-w-0 flex-1">
            <Input
              id={`${id}-name`}
              name="name"
              aria-label={gt`Role name`}
              required
              maxLength={64}
              autoComplete="off"
              placeholder={gt`Security Auditor`}
              readOnly={readOnly}
              value={draft.name}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${id}-name-error` : undefined}
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </div>
        </div>
        {nameError && <FieldError id={`${id}-name-error`}>{nameError}</FieldError>}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-1.5 [&_textarea]:field-sizing-fixed [&_textarea]:resize-none">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Label htmlFor={`${id}-instructions`}>{gt`Standing instructions`}</Label>
          {showCount && (
            <span id={`${id}-count`} className="text-xs text-muted-foreground tabular-nums">
              {gt`${{ count: draft.instructions.length }} of ${{ limit: ROLE_INSTRUCTIONS_LIMIT }} characters`}
            </span>
          )}
        </div>
        <Textarea
          id={`${id}-instructions`}
          name="instructions"
          rows={4}
          required
          maxLength={ROLE_INSTRUCTIONS_LIMIT}
          placeholder={gt`What this role owns, how it works, and when it hands off to teammates.`}
          readOnly={readOnly}
          value={draft.instructions}
          aria-invalid={invalid?.instructions || undefined}
          aria-describedby={[
            invalid?.instructions ? `${id}-instructions-error` : "",
            showCount ? `${id}-count` : "",
            `${id}-path`,
          ]
            .filter(Boolean)
            .join(" ")}
          onChange={(event) => onChange({ instructions: event.target.value })}
        />
        {invalid?.instructions && (
          <FieldError id={`${id}-instructions-error`}>
            {gt`Enter instructions for this role.`}
          </FieldError>
        )}
        <p
          id={`${id}-path`}
          className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground"
        >
          <FileTextIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0">
            {path === null ? (
              gt`Saved as a project note`
            ) : (
              <>
                {gt`Saved to`}{" "}
                <code dir="ltr" className="font-mono wrap-anywhere">
                  {path}
                </code>
                {creating && (
                  <>
                    {" · "}
                    {gt`The file name is permanent`}
                  </>
                )}
              </>
            )}
          </span>
        </p>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border bg-muted/40 p-3">
        <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:grid-cols-2">
          <div
            role="group"
            aria-labelledby={`${id}-model`}
            className="grid min-w-0 grid-cols-1 gap-1.5"
          >
            <span id={`${id}-model`} className={fieldLabel}>{gt`Model`}</span>
            <RoleModelPicker
              layout="editor"
              environmentId={environmentId}
              projectId={projectId}
              selection={draft.modelSelection}
              access={draft}
              disabled={readOnly}
              onPick={(modelSelection) => onChange({ modelSelection })}
            />
          </div>
          <div
            role="group"
            aria-labelledby={`${id}-permissions`}
            aria-describedby={`${id}-permission`}
            className="grid min-w-0 grid-cols-1 gap-1.5"
          >
            <span id={`${id}-permissions`} className={fieldLabel}>{gt`Permissions`}</span>
            <div className="grid min-w-0 grid-cols-1 gap-1">
              <RolePermissionSelect
                environmentId={environmentId}
                value={draft.permissionMode}
                disabled={readOnly}
                onChange={(permissionMode) => onChange({ permissionMode })}
              />
              <p id={`${id}-permission`} className={hint}>
                {permission?.disabledReason ?? permission?.description}
              </p>
            </div>
          </div>
        </div>
        <RoleSegments
          label={gt`Works in`}
          value={draft.workspaceMode}
          options={workspaces.map((value) => ({ value, label: m(WORKSPACE_LABELS[value]) }))}
          disabled={readOnly}
          onChange={(workspaceMode) => onChange({ workspaceMode })}
        />
      </div>

      <Collapsible>
        <div className="border-t pt-2">
          <CollapsibleTrigger
            aria-labelledby={`${id}-options`}
            aria-describedby={`${id}-summary`}
            className="group grid min-h-9 w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5 rounded-lg px-1 py-1.5 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[auto_auto_minmax(0,1fr)] pointer-coarse:min-h-11"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground motion-chevron group-data-panel-open:rotate-90"
            />
            <span id={`${id}-options`} className={fieldLabel}>{gt`Memory & tools`}</span>
            <span
              id={`${id}-summary`}
              className="col-start-2 min-w-0 truncate text-xs text-muted-foreground group-data-panel-open:hidden sm:col-start-3 sm:text-end"
            >
              {draft.autoRefreshMemory ? gt`Automatic memory` : gt`Manual memory`}
              {" · "}
              {tools}
            </span>
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel>
          <div className="grid min-w-0 grid-cols-1 gap-4 px-1 pt-3 pb-1">
            <label className="flex min-h-8 cursor-pointer items-center gap-3 pointer-coarse:min-h-11">
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className={fieldLabel}>{gt`Update memory automatically`}</span>
                <span id={`${id}-memory`} className={hint}>
                  {gt`Saves what matters from this role's chat after handoffs and before a long chat is compacted. Uses the project's text generation model.`}
                </span>
              </span>
              <Switch
                checked={draft.autoRefreshMemory}
                disabled={readOnly}
                aria-label={gt`Update memory automatically`}
                aria-describedby={`${id}-memory`}
                onCheckedChange={(autoRefreshMemory) => onChange({ autoRefreshMemory })}
              />
            </label>
            <div className="grid min-w-0 grid-cols-1 gap-2">
              {noServers ? (
                <p className={hint}>{gt`Read-only roles can't use tool servers.`}</p>
              ) : (
                <RoleSegments
                  label={gt`Tool servers`}
                  value={allowedMcpServers ? "chosen" : "all"}
                  options={[
                    { value: "all", label: gt`All available` },
                    { value: "chosen", label: gt`Choose servers` },
                  ]}
                  disabled={readOnly}
                  onChange={(value) =>
                    onChange({ allowedMcpServers: value === "chosen" ? [] : undefined })
                  }
                />
              )}
              {!noServers && allowedMcpServers && (
                <McpServerChoices
                  environmentId={environmentId}
                  projectId={projectId}
                  allowed={allowedMcpServers}
                  readOnly={readOnly}
                  onChange={(next) => onChange({ allowedMcpServers: next })}
                />
              )}
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </>
  );
}
