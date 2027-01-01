import { useAtomValue } from "@effect/atom-react";
import {
  isRoleProviderBlocked,
  rolePermissionSave,
  roleThreadRuntimeMode,
} from "@t3tools/client-runtime/state/roles";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  isRuntimeModeAbove,
  type ModelSelection,
  type ProjectRole,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, CircleAlertIcon, EyeIcon } from "lucide-react";
import { use, useId, useRef, useState } from "react";

import { useManagedPolicy } from "~/state/managedPolicy";
import { roleEnvironment } from "~/state/roles";
import {
  RuntimeModeLimitsTargetContext,
  useProviderRuntimeModeLimits,
} from "~/state/runtimeModeLimits";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  ComposerControl,
  ComposerControlIcon,
  type ComposerControlSize,
} from "../chat/ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "../chat/composerEventScope";
import {
  resolveRuntimeModeOptions,
  runtimeModeConfig,
  runtimeModeOptions,
} from "../chat/runtimeModeConfig";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import { DesignStudioContext } from "../design/designStudio";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RoleProtectionNotice } from "./RoleProtectionNotice";
import { useRoleModel } from "./useRoleModel";

type PermissionMode = ProjectRole["permissionMode"];

export interface RolePermissionControlProps {
  readonly environmentId: EnvironmentId;
  /** The live role from its team, so a save always starts from the latest revision. */
  readonly role: ProjectRole;
  /** The model this chat uses now. Without it, the role's own or its project's default. */
  readonly modelSelection?: ModelSelection | null | undefined;
  /** Why the permission can't change here, such as an archived chat. */
  readonly disabledReason?: string | undefined;
  readonly size?: ComposerControlSize;
  /** Shows only the icon. The name stays for assistive technology. */
  readonly iconOnly?: boolean;
  /** Closes the menu while the control is out of sight. */
  readonly hidden?: boolean;
  /** Answers the composer.mode shortcut. Only a role chat's composer sets it. */
  readonly shortcut?: boolean;
  /** Runs before a new permission is saved, while the role still has its old one. */
  readonly onBeforeSave?: (() => void) | undefined;
}

/** Shows and saves a role's permission, for every chat the role has. */
export function RolePermissionControl(props: RolePermissionControlProps) {
  const { environmentId, role } = props;
  return (
    <PermissionMenu key={JSON.stringify([environmentId, role.projectId, role.id])} {...props} />
  );
}

function PermissionMenu({
  environmentId,
  role,
  modelSelection,
  disabledReason,
  size = "sm",
  iconOnly = false,
  hidden = false,
  shortcut = false,
  onBeforeSave,
}: RolePermissionControlProps) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useComposerMenuState(hidden);
  const [answered, setAnswered] = useState<ProjectRole | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuProps = useComposerMenuProps();
  const managedPolicy = useManagedPolicy(environmentId);
  const canManage = useAtomValue(roleEnvironment.save.permissionAtom(environmentId));
  const save = useAtomCommand(roleEnvironment.save, { reportFailure: false });
  const limits = useProviderRuntimeModeLimits(use(RuntimeModeLimitsTargetContext));
  const designing = use(DesignStudioContext)?.mode === "design";
  const { entry } = useRoleModel(
    environmentId,
    role.projectId,
    modelSelection ?? role.modelSelection,
  );

  // The save's answer can arrive before the team's own update.
  const current = answered && answered.revision > role.revision ? answered : role;
  const value = current.permissionMode;
  const provider = entry?.snapshot;
  const agent = entry?.displayName ?? "";
  // Unknown while providers load, which is no reason to refuse the choice.
  const unprotected = isRoleProviderBlocked("read-only", provider);
  const label = (mode: PermissionMode) =>
    mode === "read-only"
      ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
      : m(runtimeModeConfig[mode].label);
  const options = [
    {
      mode: "read-only" as PermissionMode,
      description: gt`Look at the project without changing it.`,
      icon: EyeIcon,
      disabledReason:
        unprotected && value !== "read-only"
          ? gt`${{ agent }} can't keep the project read-only. Choose another model first.`
          : undefined,
    },
    ...resolveRuntimeModeOptions(
      runtimeModeOptions,
      managedPolicy,
      m,
      limits,
      provider?.runtimeModeDescriptions,
    ).map(({ mode, description, icon, disabledReason: reason }) => {
      const runs = roleThreadRuntimeMode(mode, { provider });
      return {
        mode: mode as PermissionMode,
        description:
          runs === mode ? description : gt`${{ agent }} runs this as ${{ mode: label(runs) }}.`,
        icon,
        disabledReason: reason,
      };
    }),
  ];
  const selected = options.find((option) => option.mode === value);
  const locked =
    disabledReason ??
    (role.archived
      ? gt`This role is archived. Restore it to change its permissions.`
      : !canManage
        ? gt`You don't have permission to change this role.`
        : null);

  const ceiling = managedPolicy?.limits?.maxRuntimeMode;
  const runs =
    value === "read-only" ? value : roleThreadRuntimeMode(value, { managedPolicy, provider });
  const replaced =
    runs === value || value === "read-only"
      ? null
      : managedPolicy && ceiling && isRuntimeModeAbove(value, ceiling)
        ? gt`${{ organization: managedPolicy.organization }} limits this role to ${{ mode: label(ceiling) }}.`
        : gt`${{ agent }} runs this role as ${{ mode: label(runs) }}.`;
  const attention = replaced !== null || (value === "read-only" && unprotected);

  async function pick(mode: PermissionMode) {
    if (saving || locked !== null || mode === value) return;
    onBeforeSave?.();
    setSaving(true);
    setError(null);
    const result = await save({
      environmentId,
      input: rolePermissionSave(current, mode),
    });
    setSaving(false);
    if (result._tag === "Success") {
      setAnswered(result.value);
      setOpen(false);
      return;
    }
    const message = atomCommandFailureMessage(result, m);
    setError(message);
    // Nobody sees the menu's own error once it is closed or its chat is gone.
    if (triggerRef.current?.getAttribute("aria-expanded") !== "true") {
      toastManager.add({
        type: "error",
        title: gt`${{ role: role.name }}'s permissions didn't change`,
        description: message,
      });
    }
  }

  return (
    <div data-role-permission="" className="min-w-0 max-w-full">
      <Menu
        open={open}
        onOpenChange={(next) => {
          if (next) setError(null);
          setOpen(next);
        }}
        onOpenChangeComplete={(next) => focusRequestedPermission(next, triggerRef.current)}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                render={
                  <ComposerControl
                    ref={triggerRef}
                    type="button"
                    size={size}
                    className="max-w-full min-w-0 shrink"
                    aria-label={gt`Role permissions: ${{ mode: label(value) }}`}
                    aria-busy={saving}
                    data-composer-shortcut={shortcut ? "composer.mode" : undefined}
                  />
                }
              />
            }
          >
            <ComposerControlIcon icon={selected?.icon ?? EyeIcon} size={size} />
            <span
              data-composer-control-label
              className={iconOnly ? "sr-only" : "flex min-w-0 items-center gap-1"}
            >
              <span className="truncate">{label(value)}</span>
              {attention && (
                <CircleAlertIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-warning-foreground"
                />
              )}
              <ChevronDownIcon
                aria-hidden="true"
                data-composer-control-chevron
                className="mh-control-chevron"
              />
            </span>
          </TooltipTrigger>
          <TooltipPopup side="top">
            {replaced ??
              gt`${{ role: role.name }}'s permissions: ${{ mode: label(value) }}. Saved on the role.`}
          </TooltipPopup>
        </Tooltip>
        <MenuPopup align="start" {...menuProps}>
          <div data-composer-permissions className="grid w-72 max-w-full grid-cols-1 gap-1">
            <div className="grid grid-cols-1 gap-0.5 px-2 py-1 text-xs text-muted-foreground">
              <span className="font-medium wrap-anywhere">
                {gt`${{ role: role.name }}'s permissions`}
              </span>
              <span>{gt`Saved on the role and used in all its chats.`}</span>
            </div>
            <MenuRadioGroup
              aria-label={gt`Role permissions`}
              aria-busy={saving}
              value={value}
              onValueChange={(mode: PermissionMode) => void pick(mode)}
            >
              {options.map(({ mode, description, icon: Icon, disabledReason: reason }) => (
                <MenuRadioItem
                  key={mode}
                  value={mode}
                  label={label(mode)}
                  aria-label={label(mode)}
                  aria-describedby={`${id}-${mode}`}
                  disabled={locked !== null || reason !== undefined}
                >
                  <span className="flex min-w-0 items-center gap-2.5 py-0.5">
                    <Icon aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block">{label(mode)}</span>
                      <span
                        id={`${id}-${mode}`}
                        className="block text-xs text-muted-foreground wrap-anywhere"
                      >
                        {reason ?? description}
                      </span>
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <div className="grid grid-cols-1 gap-1 px-2 text-xs wrap-anywhere *:pb-1">
              {locked !== null && <p className="text-muted-foreground">{locked}</p>}
              {replaced !== null && <p className="text-warning-foreground">{replaced}</p>}
              {value === "read-only" && provider && <RoleProtectionNotice provider={provider} />}
              {designing && value !== "read-only" && (
                <p className="text-muted-foreground">
                  {gt`While this chat is in Design, the project stays read-only.`}
                </p>
              )}
              {saving && (
                <p role="status" className="text-muted-foreground">
                  {gt`Saving…`}
                </p>
              )}
              {error !== null && (
                <p role="alert" className="text-destructive-foreground">
                  {error}
                </p>
              )}
            </div>
          </div>
        </MenuPopup>
      </Menu>
    </div>
  );
}
