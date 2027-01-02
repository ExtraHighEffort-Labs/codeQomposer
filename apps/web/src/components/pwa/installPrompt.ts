import {
  isIosBrowser,
  pwaInstallMode,
  type PwaInstallMode,
} from "@t3tools/client-runtime/state/pwa";

interface BeforeInstallPromptEvent extends Event {
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
  readonly prompt: () => Promise<unknown>;
}

const STANDALONE_QUERY = "(display-mode: standalone)";

let prompt: BeforeInstallPromptEvent | null = null;
let prompting = false;
let declined = false;
let installed = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

// Chrome offers the prompt once, soon after the page loads, which can be before the app's main
// bundle runs. Keep this module free of React so the bootstrap can load it first.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event as BeforeInstallPromptEvent;
    // Chrome offers it only while the app is not installed, so an earlier install was removed.
    installed = false;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    installed = true;
    emit();
  });
}

function runsAsApp(): boolean {
  return (
    window.matchMedia(STANDALONE_QUERY).matches ||
    // iOS reports a page opened from the Home Screen here.
    ("standalone" in navigator && navigator.standalone === true)
  );
}

export function readInstallMode(): PwaInstallMode {
  return pwaInstallMode({
    installed: installed || runsAsApp(),
    canPrompt: prompt !== null,
    declined,
    ios: isIosBrowser(navigator),
  });
}

export function subscribeInstallMode(listener: () => void): () => void {
  // Installing from a desktop tab moves that tab into the app's own window.
  const standalone = window.matchMedia(STANDALONE_QUERY);
  listeners.add(listener);
  standalone.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    standalone.removeEventListener("change", listener);
  };
}

/** Call straight from the tap: the browser shows its prompt only then. Resolves true if accepted. */
export async function requestInstall(): Promise<boolean> {
  const offered = prompt;
  if (offered === null || prompting) return false;
  prompting = true;
  const accepted = await offered
    .prompt()
    .then(() => offered.userChoice)
    .then(
      ({ outcome }) => outcome === "accepted",
      () => false,
    );
  prompting = false;
  // A prompt works once. Chrome may already have offered the next one.
  if (prompt === offered) prompt = null;
  if (accepted) installed = true;
  else declined = true;
  emit();
  return accepted;
}
