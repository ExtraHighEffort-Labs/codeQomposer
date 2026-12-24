import { isElementOfAnyWindow } from "./ownerWindow";

const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");

/** Includes focused descendants of open shadow roots, whose key events target the host. */
export function isEditableFocused(target: EventTarget | null = document.activeElement): boolean {
  let element = isElementOfAnyWindow(target) ? target : null;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element !== null && element.closest(EDITABLE_SELECTOR) !== null;
}

/** A shortcut recorder owns every key it hears, including keys bound to app commands. */
export function isKeybindingCaptureTarget(target: EventTarget | null): boolean {
  return isElementOfAnyWindow(target) && target.closest("[data-keybinding-capture]") !== null;
}
