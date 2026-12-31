import { isEditableFocused } from "~/lib/editableFocus";
import { eventDocument, isElementOfAnyWindow } from "~/lib/ownerWindow";
import { isPreviewFocused } from "~/lib/previewFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { registerCommands } from "~/shortcuts/dispatcher";
import { hasPresentedActiveVoiceInput } from "~/speech/voiceInputSession";
import { ESCAPE_LAYER_SELECTOR } from "../chat/composerFocusRedirect";

const COMPOSER = '[data-testid="composer-editor"][data-composer-rich-text="true"]';
const NON_TEXT = "img, li, blockquote, pre, hr, [contenteditable='false']";

/** A chat opens with its composer focused, so an untouched one must not hold on to Escape. */
function isIdleComposer(target: EventTarget | null) {
  const composer = isElementOfAnyWindow(target) ? target.closest(COMPOSER) : null;
  return (
    composer !== null &&
    composer.textContent === "" &&
    composer.querySelector(NON_TEXT) === null &&
    !composer.hasAttribute("aria-activedescendant") &&
    !hasPresentedActiveVoiceInput()
  );
}

function leavesChat(event: KeyboardEvent, button: HTMLElement) {
  if (event.key !== "Escape" || event.repeat || event.isComposing || event.keyCode === 229) {
    return false;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (button.closest("[inert]") || button.getClientRects().length === 0) return false;
  const doc = eventDocument(event);
  const { target } = event;
  // Side panels and side chats sit beside this chat and keep their own Escape.
  const inChat =
    target === doc.body ||
    (isElementOfAnyWindow(target) &&
      button.closest("[data-chat-column]")?.contains(target) === true &&
      target.closest("[data-side-chat-pane]") === null);
  return (
    inChat &&
    (!isEditableFocused(target) || isIdleComposer(target)) &&
    !isTerminalFocused(doc) &&
    !isPreviewFocused(doc) &&
    !isModelPickerOpen(doc) &&
    doc.querySelector(ESCAPE_LAYER_SELECTOR) === null
  );
}

/** Runs `leave` for an Escape that nothing else in the chat wanted. */
export function registerRoomEscape(button: HTMLElement, leave: () => void) {
  const view = button.ownerDocument.defaultView ?? window;
  const free = new WeakSet<KeyboardEvent>();
  // Judged before anything reacts, since a menu this key closes is gone by the time it bubbles.
  const stopJudging = registerCommands(
    {},
    {
      view,
      capture: true,
      onKeyDown: (event) => {
        if (leavesChat(event, button)) free.add(event);
        return false;
      },
    },
  );
  const stopObserving = registerCommands(
    {},
    {
      view,
      observe: (event, consumed) => {
        if (consumed || !free.has(event)) return;
        // Stopping a running agent listens on the window too, and can hear the key after this.
        view.setTimeout(() => {
          if (!event.defaultPrevented && button.isConnected) leave();
        });
      },
    },
  );
  return () => {
    stopJudging();
    stopObserving();
  };
}
