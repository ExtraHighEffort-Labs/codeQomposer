import "./components/pwa/installPrompt";
import { pwaShortcutTarget } from "@t3tools/client-runtime/state/pwa";
import { isElectron } from "./env";
import { showBootError } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";

handleChunkLoadErrors();

// Resolve the launch intent before the router decides whether to restore a previous workspace.
if (!isElectron) {
  const shortcut = pwaShortcutTarget(window.location);
  if (shortcut) window.history.replaceState(window.history.state, "", shortcut.href);
}

// Safari has no Symbol.dispose, so a lowered `using` finds no disposer there and throws.
for (const name of ["dispose", "asyncDispose"] as const) {
  if (!(name in Symbol)) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = import("./main")
  .then(({ startup }) => startup)
  .catch((error: unknown) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  });
