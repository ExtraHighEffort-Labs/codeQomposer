import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { isInSideChatPane } from "../../lib/sideChatPane";

// Window listeners still receive body events while their conversation is hidden.
export function ownsGlobalComposerInput(
  element: HTMLElement | null | undefined,
  embedded: boolean,
  target: EventTarget | null,
): boolean {
  if (
    element === null ||
    (element && (!element.isConnected || element.closest("[hidden], [inert]")))
  )
    return false;
  if (!embedded) return !isInSideChatPane(target);
  const inline = element?.closest("[data-inline-side]");
  return (
    !!inline &&
    (!isInSideChatPane(target) || (isElementOfAnyWindow(target) && inline.contains(target)))
  );
}
