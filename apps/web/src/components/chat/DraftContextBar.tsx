import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  Columns2Icon,
  SquarePenIcon,
} from "lucide-react";
import { effectiveShortcutsForCommand, formatShortcutLabel } from "../../keybindings";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ComposerSurface } from "./ComposerSurface";

export function DraftContextBar({
  onCompare,
  comparing,
}: {
  onCompare?: (() => void) | undefined;
  comparing: boolean;
}) {
  const gt = useGT();
  return (
    <div className="cq-draft-bar flex min-w-0 flex-wrap items-center gap-2 px-1">
      <ComposerSurface.ContextSlot className="min-w-0" />
      {onCompare && (
        <button type="button" className="cq-draft-link" onClick={onCompare}>
          <Columns2Icon aria-hidden /> {comparing ? gt`Choose another model` : gt`Compare models`}
        </button>
      )}
    </div>
  );
}

export function DraftSendMenu({
  draft,
  disabled,
  reason,
  keybindings,
  requiresModifier,
  onSubmit,
}: {
  draft: boolean;
  disabled: boolean;
  reason: string | null;
  keybindings: ResolvedKeybindingsConfig;
  requiresModifier: boolean;
  onSubmit: (intent: "foreground" | "background" | "send-new") => void;
}) {
  const gt = useGT();
  const shortcuts = effectiveShortcutsForCommand(keybindings, "composer.sendBackground", {
    context: {
      editableFocus: true,
      composerFocus: true,
      draftThreadRoute: true,
      composerRequiresModifier: requiresModifier,
    },
  });
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-draft-send-menu=""
            data-inactive={disabled || reason !== null}
            aria-label={gt`Send options`}
          />
        }
      >
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        <MenuItem disabled={disabled || reason !== null} onClick={() => onSubmit("foreground")}>
          <ArrowUpIcon aria-hidden />
          {gt`Send`}
        </MenuItem>
        <MenuItem disabled={disabled || reason !== null} onClick={() => onSubmit("send-new")}>
          <SquarePenIcon aria-hidden />
          {gt`Send and new thread`}
        </MenuItem>
        {draft && (
          <MenuItem disabled={disabled || reason !== null} onClick={() => onSubmit("background")}>
            <ArrowUpRightIcon aria-hidden />
            {gt`Run in background`}
            {shortcuts.slice(0, 1).map((shortcut) => {
              const label = formatShortcutLabel(shortcut);
              return <Kbd key={label}>{label}</Kbd>;
            })}
          </MenuItem>
        )}
        {reason && <p className="max-w-64 px-3 py-1 text-muted-foreground text-xs">{reason}</p>}
      </MenuPopup>
    </Menu>
  );
}
