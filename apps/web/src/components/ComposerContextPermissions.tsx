import type { EnvironmentId, ProviderInstanceId, RuntimeMode } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { use } from "react";
import { T, useGT, useMessages } from "gt-react";

import { shortcutLabelForCommand } from "../keybindings";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../state/environments";
import { useManagedPolicy } from "../state/managedPolicy";
import {
  RuntimeModeLimitsTargetContext,
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../state/runtimeModeLimits";
import { primaryServerKeybindingsAtom } from "../state/server";
import { HiddenThreadContext } from "./chat/backgroundThread";
import { ComposerControl } from "./chat/ComposerControl";
import {
  ComposerPermissionsSection,
  type ComposerPermissionDetails,
} from "./chat/ComposerFooterControls";
import { useComposerContextInCard } from "./chat/ComposerSurface";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { useComposerMenuState } from "./chat/useComposerMenuState";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
  runtimeModeConfig,
} from "./chat/runtimeModeConfig";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { Menu, MenuPopup, MenuTrigger } from "./ui/menu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function ComposerContextPermissions(props: {
  environmentId: EnvironmentId | null;
  permission?: ComposerPermissionDetails | undefined;
  runtimeMode: RuntimeMode;
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  /** The one provider this draft sends to and its folder; undefined for a multi-model send. */
  instanceId: ProviderInstanceId | undefined;
  cwd: string | null;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.mode",
  );
  const { mode, modes } = resolveCompatibleRuntimeMode(
    props.runtimeMode,
    props.supportedRuntimeModes,
  );
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
  // A multi-model send names no provider, so it keeps the shared descriptions.
  const provider =
    props.environmentId === null
      ? undefined
      : providers
          .get(props.environmentId)
          ?.find(({ instanceId }) => instanceId === props.instanceId);
  const limitsFor = runtimeModeLimitsTarget(props.environmentId, props.instanceId, props.cwd);
  const options = resolveRuntimeModeOptions(
    modes,
    useManagedPolicy(props.environmentId),
    messages,
    useProviderRuntimeModeLimits(limitsFor),
    provider?.runtimeModeDescriptions,
  );
  const composerMenuProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(use(HiddenThreadContext));
  const { icon: Icon } = runtimeModeConfig[mode];
  const label = messages(runtimeModeConfig[mode].label);
  const contextInCard = useComposerContextInCard();
  // Inside the card, the row under the message names the permissions.
  if (contextInCard) return null;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                size="xs"
                className="ms-auto min-w-0 shrink-0"
                aria-label={gt`Permissions: ${{ label }}`}
                data-composer-context-control
              />
            }
          />
        }
        label={
          <>
            <T>Permissions</T>
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        <Icon aria-hidden="true" className="size-3" />
        <ComposerContextLabel>{label}</ComposerContextLabel>
      </SharedTooltipTrigger>
      <MenuPopup side="top" align="end" {...composerMenuProps}>
        <RuntimeModeLimitsTargetContext value={limitsFor}>
          <ComposerPermissionsSection
            permission={props.permission}
            runtimeMode={mode}
            runtimeModeOptions={options}
            onRuntimeModeChange={props.onRuntimeModeChange}
          />
        </RuntimeModeLimitsTargetContext>
      </MenuPopup>
    </Menu>
  );
}
