import { useGT } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";

import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { isEditableFocused } from "~/lib/editableFocus";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";

/** What a desk or a thing on the wall has to say, over the chat on a phone instead of above it. */
export function StudioRoomSheet({
  open,
  onClose,
  opener,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Finds what takes focus back. */
  readonly opener: () => HTMLElement | null;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const popup = useRef<HTMLDivElement>(null);
  const keyboardOpen = useSoftwareKeyboardOpen();
  const focused = () => popup.current?.ownerDocument.activeElement ?? null;
  const makeWay = useEffectEvent(() => {
    const field = focused();
    const searches = popup.current?.contains(field) === true && isEditableFocused(field);
    if (open && !searches) onClose();
  });
  // Runs as the keyboard opens, so one still on its way out does not close a sheet just opened.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a phone only reports that its keyboard opened, and the sheet stays when that was for a search field of its own
  useEffect(() => {
    if (keyboardOpen) makeWay();
  }, [keyboardOpen]);

  function returnFocus() {
    const active = focused();
    // What a choice here opened has the focus by now.
    return active && active !== active.ownerDocument.body && !popup.current?.contains(active)
      ? false
      : opener();
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        // Holding Escape closes a dialog in here, and its repeats would close this as well.
        if (!next && details.reason === "escape-key" && details.event.repeat) {
          return details.cancel();
        }
        if (!next) onClose();
      }}
    >
      <SheetPopup
        ref={popup}
        side="bottom"
        // The look of Team chat options.
        data-studio-options=""
        data-studio-details=""
        // A search field in here would bring up the keyboard as it takes focus.
        initialFocus={popup}
        finalFocus={returnFocus}
      >
        <SheetTitle className="sr-only">{gt`Room details`}</SheetTitle>
        {children}
      </SheetPopup>
    </Sheet>
  );
}
