import type { DesignVersionActions } from "@t3tools/client-runtime/state/design-toolbar";
import { designVersionTitle } from "@t3tools/client-runtime/state/design-toolbar";
import type { DesignSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  Columns2Icon,
  EllipsisIcon,
  FileTextIcon,
  HistoryIcon,
  MapPinPlusIcon,
  MonitorIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { RefObject } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { designName } from "../preview/designName";
import type { DesignPins } from "../preview/DesignPins";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { DesignTool } from "./DesignToolbar";
import { useDesignPreview } from "./useDesignPreview";

/** Everything else that can be done with the design on screen. */
export function DesignMoreMenu({
  threadRef,
  triggerRef,
  renameField,
  version,
  disabled,
  stylesOpen,
  onStyles,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  /** Takes focus after Rename, whose form opens outside the menu. */
  readonly renameField: RefObject<HTMLInputElement | null>;
  /** The saved version on screen; null for the draft, whose own tools are below it. */
  readonly version: {
    readonly snapshot: DesignSnapshot;
    readonly actions: DesignVersionActions;
    /** Null without permission to pin here. */
    readonly pins: DesignPins | null;
    readonly onPin: () => void;
    readonly onBack: () => void;
    readonly onRename: () => void;
    readonly onRestore: () => void;
    readonly onDelete: () => void;
  } | null;
  /** A change to the design is being saved. */
  readonly disabled: boolean;
  /** Whether the design system files show; null when there are none. */
  readonly stylesOpen: boolean | null;
  readonly onStyles: (open: boolean) => void;
}) {
  const gt = useGT();
  const snapshot = version?.snapshot ?? null;
  const { step, dialog } = useDesignPreview(threadRef, snapshot);
  const name = snapshot ? designName(gt, snapshot) : "";
  const deletes = version?.actions.delete ?? null;
  const protectedReason =
    deletes === "protected" ? gt`This version is used by a build and can't be deleted.` : null;
  const confirmDelete = async () => {
    if (version === null) return;
    const confirmed = await requestConfirmDialog(
      gt`Delete ${{ version: designVersionTitle(version.snapshot) }}?\nThis can't be undone. Your draft and other versions will stay.`,
      { variant: "destructive", confirmLabel: gt`Delete ${{ name }}` },
    );
    // A remote deletion, a build or a change of chat can take the target away while the dialog is open.
    if (confirmed && triggerRef.current?.dataset.designDeletes === version.snapshot.id)
      version.onDelete();
  };
  const notes = [step?.blocked, protectedReason].filter((note) => note != null);
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <DesignTool
              ref={triggerRef}
              size="icon-sm"
              variant="ghost-muted"
              hint={gt`More actions`}
              aria-label={gt`More actions`}
              data-design-deletes={deletes === "allowed" && !disabled ? snapshot?.id : undefined}
              // Where focus returns when pinning is paused.
              data-feedback-launch={version?.pins ? "" : undefined}
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end" finalFocus={() => renameField.current ?? true}>
          {version ? (
            <>
              <MenuItem onClick={version.onBack}>
                <ArrowLeftIcon aria-hidden="true" />
                <MenuItemLabel>{gt`Back to draft`}</MenuItemLabel>
              </MenuItem>
              {version.pins ? (
                <MenuItem
                  disabled={version.pins.disabled || version.pins.busy}
                  onClick={version.onPin}
                >
                  <MapPinPlusIcon aria-hidden="true" />
                  <MenuItemLabel>
                    {version.pins.unsent !== null
                      ? gt`Resume notes`
                      : gt({ context: "button that pins comments on a design" })`Pin`}
                  </MenuItemLabel>
                  {version.pins.unsent !== null ? (
                    <MenuItemDetail>{version.pins.unsent}</MenuItemDetail>
                  ) : null}
                </MenuItem>
              ) : null}
              {step ? (
                <MenuItem
                  disabled={step.blocked !== null || step.opening}
                  aria-description={step.blocked ?? undefined}
                  onClick={step.run}
                >
                  {step.compares ? (
                    <Columns2Icon aria-hidden="true" />
                  ) : (
                    <MonitorIcon aria-hidden="true" />
                  )}
                  <MenuItemLabel>
                    {step.compares
                      ? gt`Compare with the app`
                      : step.opening
                        ? gt`Opening…`
                        : gt`Open in Preview`}
                  </MenuItemLabel>
                </MenuItem>
              ) : null}
            </>
          ) : null}
          <MenuCheckboxItem
            indicatorPlacement="end"
            closeOnClick
            checked={stylesOpen === true}
            disabled={stylesOpen === null}
            onCheckedChange={onStyles}
            aria-description={gt`Design system: DESIGN.md and tokens.css`}
          >
            <span className="flex items-center gap-2">
              <FileTextIcon aria-hidden="true" className="opacity-80" />
              {gt({ context: "button that shows the design system files" })`Style`}
            </span>
          </MenuCheckboxItem>
          {version && (version.actions.rename || version.actions.restore) ? (
            <>
              <MenuSeparator />
              {version.actions.rename ? (
                <MenuItem disabled={disabled} onClick={version.onRename}>
                  <PencilIcon aria-hidden="true" />
                  <MenuItemLabel>{gt`Rename ${{ name }}`}</MenuItemLabel>
                </MenuItem>
              ) : null}
              {version.actions.restore ? (
                <MenuItem disabled={disabled} onClick={version.onRestore}>
                  <HistoryIcon aria-hidden="true" />
                  <MenuItemLabel>{gt`Restore ${{ name }}`}</MenuItemLabel>
                </MenuItem>
              ) : null}
            </>
          ) : null}
          {deletes ? (
            <>
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                disabled={disabled || deletes === "protected"}
                aria-description={protectedReason ?? undefined}
                onClick={() => void confirmDelete()}
              >
                <Trash2Icon aria-hidden="true" />
                <MenuItemLabel>{gt`Delete ${{ name }}`}</MenuItemLabel>
              </MenuItem>
            </>
          ) : null}
          {notes.map((note) => (
            <p key={note} className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
              {note}
            </p>
          ))}
        </MenuPopup>
      </Menu>
      {dialog}
    </>
  );
}
