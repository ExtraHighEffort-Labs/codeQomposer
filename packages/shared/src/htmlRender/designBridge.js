import { createDesignCanvas } from "./designCanvas.js";
import { listenForShortcuts } from "./shortcuts.js";
import {
  DESIGN_COMMAND_METHOD,
  DESIGN_EVENT_METHOD,
  DESIGN_NONCE_FRAGMENT_KEY,
} from "./protocol.ts";

const host = window.parent;
const nonce = new RegExp(`[#&]${DESIGN_NONCE_FRAGMENT_KEY}=([^&]*)`).exec(location.hash)?.[1];
const connected = host !== window && nonce !== undefined;

const send = (params) => {
  host.postMessage({ jsonrpc: "2.0", method: DESIGN_EVENT_METHOD, nonce, params }, "*");
};

// First, so a click that chooses an element never reaches the link under it.
const canvas = connected ? createDesignCanvas(send) : null;

// The page may be asked to leave by a link or a form; neither is part of a prototype.
for (const type of ["click", "auxclick"]) {
  document.addEventListener(
    type,
    (event) => {
      // For a click inside a shadow root, the target is only the root's host.
      const link = event.composedPath().find((node) => node.matches?.("a, area"));
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href") ?? link.getAttribute("xlink:href") ?? "";
      // Replacing keeps the app's Back button out of the prototype, and `:target` still works.
      if (type === "click" && href.startsWith("#")) location.replace(href);
    },
    true,
  );
}
document.addEventListener("submit", (event) => event.preventDefault(), true);

if (canvas) {
  listenForShortcuts();

  let frame = 0;
  window.addEventListener(
    "scroll",
    () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        send({ type: "scroll", x: scrollX, y: scrollY });
      });
    },
    { passive: true },
  );

  window.addEventListener("message", ({ source, data }) => {
    if (source !== host || data?.method !== DESIGN_COMMAND_METHOD || data.nonce !== nonce) return;
    const command = data.params;
    if (command?.type === "select-mode") {
      canvas.setMode(command);
    } else if (command?.type === "select") {
      canvas.select(command);
    } else if (command?.type === "step") {
      canvas.step(command.later === true);
    } else if (command?.type === "note") {
      canvas.note(command.text);
    } else if (command?.type === "scroll-to") {
      window.scrollTo({ left: command.x, top: command.y, behavior: "instant" });
    } else if (command?.type === "preview-tokens") {
      for (const [name, value] of Object.entries(command.tokens)) {
        if (value === null) document.documentElement.style.removeProperty(name);
        else document.documentElement.style.setProperty(name, value);
      }
    }
  });

  document.addEventListener("DOMContentLoaded", () => send({ type: "ready" }));
}
