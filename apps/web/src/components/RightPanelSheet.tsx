import { useLocation } from "@tanstack/react-router";
import { T } from "gt-react";
import { use, type ReactNode, useRef, useState } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { ConversationNavigatorOpen } from "./sidebar/conversationNavigatorState";
import { isAppModalPage } from "./sidebar/mainAppLocation";

import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";
import { useMobileSidebarSheetMounted } from "./ui/sidebar";

function focusedControl({ activeElement, body }: Document) {
  return activeElement === body ? null : (activeElement as HTMLElement | null);
}

/** The chat header is drawn anew when the sheet opens and closes, so its buttons are looked up again. */
function currentControl(opener: HTMLElement): HTMLElement | null {
  if (opener.isConnected) return opener;
  const { ownerDocument, id, tagName } = opener;
  if (id) return ownerDocument.getElementById(id);
  const label = opener.getAttribute("aria-label");
  if (!label) return null;
  const named = ownerDocument.querySelectorAll<HTMLElement>(
    `${tagName}[aria-label="${CSS.escape(label)}"]`,
  );
  return [...named].find((element) => element.checkVisibility()) ?? null;
}

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  const view = useOwnerWindow();
  const popupRef = useRef<HTMLDivElement>(null);
  // Keep the workspace out of the focus order until the mobile drawer finishes closing.
  const sidebarMounted = useMobileSidebarSheetMounted();
  const navigating = use(ConversationNavigatorOpen);
  const covered = useLocation({ select: (location) => isAppModalPage(location.pathname) });
  const suspended = navigating || covered || sidebarMounted;
  const [wasOpen, setWasOpen] = useState(props.open);
  // Read before commit, which replaces the header and the button with it.
  const [opener, setOpener] = useState(() => (props.open ? focusedControl(view.document) : null));
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setOpener(focusedControl(view.document));
  }

  function returnFocus() {
    const active = focusedControl(view.document);
    if (active && !popupRef.current?.contains(active)) return false;
    if (!opener || suspended) return true;
    // The header that replaces the opener's joins the page with the commit that is running now.
    queueMicrotask(() => {
      // Studio may already have restored the original card after a split pane became a sheet.
      const current = focusedControl(view.document);
      if (current && !popupRef.current?.contains(current)) return;
      const target =
        currentControl(opener) ??
        view.document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
      target?.focus({ preventScroll: true });
    });
    return false;
  }

  return (
    <Sheet
      open={props.open && !suspended}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        ref={popupRef}
        transitionDurationMs={sidebarMounted ? 0 : props.animationDurationMs}
        side="right"
        showCloseButton={false}
        keepMounted
        // Focusing the first tool by keyboard would open its tooltip, which then takes the next Escape.
        initialFocus={popupRef}
        finalFocus={returnFocus}
        data-mh-panel-sheet=""
      >
        <SheetHeader className="sr-only">
          <SheetTitle>
            <T>Workspace panel</T>
          </SheetTitle>
        </SheetHeader>
        {props.children}
      </SheetPopup>
    </Sheet>
  );
}
