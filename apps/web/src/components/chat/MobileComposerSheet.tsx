import type { MobileComposerNotice } from "@t3tools/client-runtime/state/mobile-composer-layout";
import type { ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import {
  type ComponentProps,
  type ComponentType,
  createContext,
  type ReactNode,
  type Ref,
  type RefObject,
  type SVGProps,
  use,
  useId,
  useRef,
} from "react";

import { ComposerHandleContext } from "~/composerHandleContext";
import { type AutoCollaborateControl, useAutoCollaborate } from "~/state/autoCollaborate";
import { RoleMessageButton } from "../roles/RoleMessageDialog";
import { useRoles } from "../roles/useRoles";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Switch } from "../ui/switch";
import { composerFloatingLayerProps } from "./composerEventScope";
import "./MobileComposer.css";

const CloseSheetContext = createContext<() => void>(() => {});

/** Opens the sheet from the phone composer's row, and marks a choice in it that affects the send. */
export function MobileComposerAddButton({
  ref,
  open,
  notice,
  disabled,
  onOpen,
}: {
  readonly ref: Ref<HTMLButtonElement>;
  readonly open: boolean;
  readonly notice: MobileComposerNotice | null;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const notices: Record<MobileComposerNotice, string> = {
    "no-provider": gt`No provider available`,
    permissions: gt`Permissions`,
    design: gt({ context: "composer mode: change a prototype" })`Design`,
    swarm: gt`Swarm`,
  };
  return (
    <div data-mobile-composer-add="" data-notice={notice ?? undefined}>
      <Button
        ref={ref}
        type="button"
        size="icon-sm-pill"
        variant="ghost-muted"
        aria-label={gt`Chat options`}
        aria-description={notice === null ? undefined : notices[notice]}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        // Losing focus here closes the keyboard, which moves the button from under the finger.
        onPointerDown={(event) => event.preventDefault()}
        onClick={onOpen}
      >
        <PlusIcon aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The phone composer's controls. It stays mounted while closed, which keeps a half-written handoff
 * and the mode shortcut. Render it outside the composer's form: React would send the forms inside
 * it, and their submits, up to that form.
 */
export function MobileComposerSheet({
  popupRef,
  open,
  opener,
  onOpenChange,
  children,
}: {
  readonly popupRef: RefObject<HTMLDivElement | null>;
  readonly open: boolean;
  readonly opener: RefObject<HTMLElement | null>;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = () => {
    const active = popupRef.current?.ownerDocument.activeElement;
    // What was chosen may have put focus in the message, a dialog or a panel by now.
    if (active && active !== active.ownerDocument.body && !popupRef.current?.contains(active)) {
      return false;
    }
    // The message had focus before, and giving it back would open the keyboard.
    return opener.current;
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (!next && details.reason === "escape-key" && details.event.repeat) {
          return details.cancel();
        }
        onOpenChange(next);
      }}
    >
      <SheetPopup
        ref={popupRef}
        side="bottom"
        keepMounted
        initialFocus={title}
        finalFocus={returnFocus}
        data-mobile-composer-sheet=""
        {...composerFloatingLayerProps}
      >
        <SheetHeader>
          <SheetTitle ref={title} tabIndex={-1}>
            {gt`Chat options`}
          </SheetTitle>
        </SheetHeader>
        <div data-mobile-composer-options="">
          <CloseSheetContext value={() => onOpenChange(false)}>
            {/* Menus in here return focus to their own button, not to the message behind the sheet. */}
            <ComposerHandleContext value={null}>{children}</ComposerHandleContext>
          </CloseSheetContext>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

/** A named control. The row leaves with its control, which decides for itself whether it applies. */
export function MobileComposerSetting({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div data-mobile-composer-setting="">
      <span>{label}</span>
      {children}
    </div>
  );
}

/** Hand off and Auto-collaborate, for a chat that belongs to a role. */
export function MobileComposerRoleSettings({
  threadRef,
  role,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly role: ProjectRole;
}) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const { projectId } = role;
  const { chatArchived } = useRoles({ ...threadRef, projectId });
  const autoCollaborate = useAutoCollaborate({ environmentId, projectId });
  return (
    <>
      {/* The host takes handoffs from open chats only. */}
      {!chatArchived && (
        <MobileComposerSetting label={gt`Message a teammate`}>
          <RoleMessageButton threadRef={threadRef} projectId={projectId} />
        </MobileComposerSetting>
      )}
      {autoCollaborate && <AutoCollaborateSetting control={autoCollaborate} />}
    </>
  );
}

function AutoCollaborateSetting({ control }: { readonly control: AutoCollaborateControl }) {
  const gt = useGT();
  const hintId = useId();
  const { on, managedBy, canEdit, pending, save } = control;
  return (
    <label data-mobile-composer-setting="">
      <span>
        {gt`Auto-collaborate`}
        <small id={hintId}>
          {managedBy
            ? gt`Managed by ${{ organization: managedBy }}.`
            : on
              ? gt`Handoffs send themselves`
              : gt`Handoffs ask you first`}
        </small>
      </span>
      <Switch
        checked={on}
        disabled={!canEdit || pending}
        aria-label={gt`Auto-collaborate`}
        aria-describedby={hintId}
        onCheckedChange={(next) => save(next)}
      />
    </label>
  );
}

interface TileContent {
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
  readonly label: string;
  readonly detail?: string | number | undefined;
}

/** A tile's look alone, for one that opens a popup over the sheet. */
export function MobileComposerTile({
  icon: Icon,
  label,
  detail,
  ...props
}: TileContent & Omit<ComponentProps<"button">, "children">) {
  return (
    <button type="button" data-mobile-composer-tile="" {...props}>
      <Icon aria-hidden />
      <span>{label}</span>
      {detail === undefined ? null : <small>{detail}</small>}
    </button>
  );
}

/** Closes the sheet and does one thing. */
export function MobileComposerAction({
  onSelect,
  ...tile
}: TileContent & {
  readonly disabled?: boolean | undefined;
  readonly onPointerEnter?: (() => void) | undefined;
  readonly onSelect: () => void;
}) {
  const close = use(CloseSheetContext);
  return (
    <MobileComposerTile
      {...tile}
      onClick={() => {
        close();
        onSelect();
      }}
    />
  );
}
