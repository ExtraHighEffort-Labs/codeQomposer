import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const PREVIEW_GUEST_PROBE_TIMEOUT_MS = 600;
const MAX_PROBE_ELEMENTS = 2_000;
const MAX_SHADOW_DEPTH = 4;

export type PreviewGuestProbeHazard =
  | "probe-failed"
  | "loading"
  | "non-restorable-url"
  | "pdf-document"
  | "open-dialog"
  | "beforeunload"
  | "dirty-form"
  | "active-media"
  | "session-storage"
  | "web-locks"
  | "unverified-dom";

const PreviewGuestProbeSchema = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  readyState: Schema.String,
  contentType: Schema.String,
  scrollX: Schema.Finite,
  scrollY: Schema.Finite,
  dirtyForm: Schema.Boolean,
  focusedEditable: Schema.Boolean,
  beforeUnload: Schema.Boolean,
  openDialog: Schema.Boolean,
  activeMedia: Schema.Boolean,
  hasSessionStorage: Schema.Boolean,
  hasWebLocks: Schema.Boolean,
  nodeBudgetExceeded: Schema.Boolean,
});

export type PreviewGuestProbeResult = typeof PreviewGuestProbeSchema.Type;
const decodePreviewGuestProbe = Schema.decodeUnknownOption(PreviewGuestProbeSchema);

export type PreviewGuestProbeVerdict =
  | {
      readonly restorable: true;
      readonly url: string;
      readonly title: string;
      readonly scrollX: number;
      readonly scrollY: number;
    }
  | {
      readonly restorable: false;
      readonly reason: PreviewGuestProbeHazard;
    };

export interface PreviewGuestProbeTarget {
  readonly executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
}

/** Only http(s) URLs can be faithfully reconstructed by reloading into the same partition. */
export function isRestorablePreviewUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  const parsed = URL.parse(rawUrl);
  return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:");
}

/** Read-only guest inspection script; never reads field values or mutates page state. */
const PREVIEW_GUEST_PROBE_SCRIPT = `(async () => {
  const MAX_NODES = ${MAX_PROBE_ELEMENTS};
  const MAX_DEPTH = ${MAX_SHADOW_DEPTH};
  const SKIP_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
  let scanned = 0;
  let dirtyForm = false;
  let openDialog = false;
  let activeMedia = false;
  let nodeBudgetExceeded = false;

  const isEditableElement = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT" || tag === "IFRAME") return true;
    if (tag === "INPUT") {
      return !SKIP_INPUT_TYPES.has(String(el.type || "text").toLowerCase());
    }
    return el.isContentEditable === true;
  };

  const inspectActiveElement = (root) => {
    let current = root?.activeElement ?? null;
    let depth = 0;
    while (current && depth <= MAX_DEPTH) {
      if (isEditableElement(current)) return true;
      const next = current.shadowRoot?.activeElement ?? null;
      if (!next || next === current) break;
      current = next;
      depth += 1;
    }
    return false;
  };

  const inspectRoot = (root, depth) => {
    if (!root || depth > MAX_DEPTH || nodeBudgetExceeded) return;
    if (
      !openDialog &&
      root.querySelector?.('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"]')
    ) {
      openDialog = true;
    }

    const media = root.querySelectorAll?.("video, audio") ?? [];
    for (const item of media) {
      scanned += 1;
      if (scanned > MAX_NODES) {
        nodeBudgetExceeded = true;
        return;
      }
      if ((!item.paused && !item.ended && item.readyState > 0) || item.srcObject != null) {
        activeMedia = true;
        break;
      }
    }

    const controls =
      root.querySelectorAll?.(
        'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
      ) ?? [];
    for (const control of controls) {
      scanned += 1;
      if (scanned > MAX_NODES) {
        nodeBudgetExceeded = true;
        return;
      }
      if (dirtyForm) continue;
      const tag = control.tagName;
      if (tag === "INPUT") {
        const type = String(control.type || "text").toLowerCase();
        if (SKIP_INPUT_TYPES.has(type)) continue;
        if (type === "file") {
          if ((control.files?.length ?? 0) > 0) dirtyForm = true;
        } else if (type === "checkbox" || type === "radio") {
          if (control.checked !== control.defaultChecked) dirtyForm = true;
        } else if (control.value !== control.defaultValue) {
          dirtyForm = true;
        }
      } else if (tag === "TEXTAREA") {
        if (control.value !== control.defaultValue) dirtyForm = true;
      } else if (tag === "SELECT") {
        for (const option of control.options ?? []) {
          if (option.selected !== option.defaultSelected) {
            dirtyForm = true;
            break;
          }
        }
      } else if (control.isContentEditable && !control.parentElement?.isContentEditable) {
        if (
          (control.textContent ?? "").trim().length > 0 ||
          control.querySelector?.("img, video, audio, canvas, iframe") != null
        ) {
          dirtyForm = true;
        }
      }
    }

    const elements = root.querySelectorAll?.("*") ?? [];
    for (const element of elements) {
      scanned += 1;
      if (scanned > MAX_NODES) {
        nodeBudgetExceeded = true;
        return;
      }
      if (element.shadowRoot) {
        inspectRoot(element.shadowRoot, depth + 1);
        if (nodeBudgetExceeded) return;
      }
      if (element.tagName === "IFRAME") {
        try {
          if (element.contentDocument) inspectRoot(element.contentDocument, depth + 1);
        } catch {}
        if (nodeBudgetExceeded) return;
      }
    }
  };

  let focusedEditable = false;
  try {
    focusedEditable = inspectActiveElement(document);
    inspectRoot(document, 0);
  } catch {
    nodeBudgetExceeded = true;
  }

  let hasSessionStorage = false;
  try {
    hasSessionStorage = window.sessionStorage.length > 0;
  } catch {
    hasSessionStorage = true;
  }

  let hasWebLocks = false;
  try {
    if (navigator.locks && typeof navigator.locks.query === "function") {
      const locks = await navigator.locks.query();
      hasWebLocks = (locks?.held?.length ?? 0) > 0;
    }
  } catch {
    hasWebLocks = false;
  }

  return {
    url: String(window.location?.href ?? ""),
    title: String(document.title ?? ""),
    readyState: String(document.readyState ?? ""),
    contentType: String(document.contentType ?? ""),
    scrollX: Math.max(0, Math.round(window.scrollX) || 0),
    scrollY: Math.max(0, Math.round(window.scrollY) || 0),
    dirtyForm,
    focusedEditable,
    beforeUnload: typeof window.onbeforeunload === "function",
    openDialog,
    activeMedia,
    hasSessionStorage,
    hasWebLocks,
    nodeBudgetExceeded,
  };
})()`;

export function parsePreviewGuestProbeResult(raw: unknown): PreviewGuestProbeResult | null {
  const parsed = Option.getOrNull(decodePreviewGuestProbe(raw));
  if (!parsed) return null;
  return {
    ...parsed,
    scrollX: Math.max(0, Math.round(parsed.scrollX) || 0),
    scrollY: Math.max(0, Math.round(parsed.scrollY) || 0),
  };
}

export function evaluatePreviewGuestProbe(
  probe: PreviewGuestProbeResult | null,
): PreviewGuestProbeVerdict {
  if (!probe) return { restorable: false, reason: "probe-failed" };
  if (probe.readyState !== "complete") return { restorable: false, reason: "loading" };
  if (!isRestorablePreviewUrl(probe.url)) {
    return { restorable: false, reason: "non-restorable-url" };
  }
  if (probe.contentType.toLowerCase() === "application/pdf") {
    return { restorable: false, reason: "pdf-document" };
  }
  if (probe.openDialog) return { restorable: false, reason: "open-dialog" };
  if (probe.beforeUnload) return { restorable: false, reason: "beforeunload" };
  if (probe.dirtyForm || probe.focusedEditable) {
    return { restorable: false, reason: "dirty-form" };
  }
  if (probe.activeMedia) return { restorable: false, reason: "active-media" };
  if (probe.hasSessionStorage) return { restorable: false, reason: "session-storage" };
  if (probe.hasWebLocks) return { restorable: false, reason: "web-locks" };
  if (probe.nodeBudgetExceeded) return { restorable: false, reason: "unverified-dom" };
  return {
    restorable: true,
    url: probe.url,
    title: probe.title,
    scrollX: probe.scrollX,
    scrollY: probe.scrollY,
  };
}

/** Restores scroll once after wake only if the page still sits at the origin on the expected route. */
export function buildRestoreScrollScript(input: {
  readonly expectedUrl: string;
  readonly scrollX: number;
  readonly scrollY: number;
}): string {
  const left = Math.max(0, Math.round(input.scrollX) || 0);
  const top = Math.max(0, Math.round(input.scrollY) || 0);
  return `(() => {
  if (window.location.href !== ${JSON.stringify(input.expectedUrl)}) return false;
  if (window.scrollX !== 0 || window.scrollY !== 0) return false;
  window.scrollTo({ left: ${left}, top: ${top}, behavior: "instant" });
  return true;
})()`;
}

export async function probePreviewGuest(
  guest: PreviewGuestProbeTarget,
  timeoutMs = PREVIEW_GUEST_PROBE_TIMEOUT_MS,
): Promise<PreviewGuestProbeResult | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const raw = await Promise.race([
      guest.executeJavaScript(PREVIEW_GUEST_PROBE_SCRIPT, false).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return parsePreviewGuestProbeResult(raw);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
