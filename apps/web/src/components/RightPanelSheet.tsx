import { useLocation } from "@tanstack/react-router";
import { T } from "gt-react";
import { use, type ReactNode } from "react";
import { ConversationNavigatorOpen } from "./sidebar/conversationNavigatorState";
import { isAppModalPage } from "./sidebar/mainAppLocation";

import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  // A resize can mount this sheet under Settings or the navigator. Only the top dialog takes focus.
  const navigating = use(ConversationNavigatorOpen);
  const covered = useLocation({ select: (location) => isAppModalPage(location.pathname) });
  return (
    <Sheet
      open={props.open && !navigating && !covered}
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
        transitionDurationMs={props.animationDurationMs}
        side="right"
        showCloseButton={false}
        keepMounted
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
