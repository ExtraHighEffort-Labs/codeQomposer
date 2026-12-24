import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import type { ReviewDiffFileStat, ScopedThreadRef } from "@t3tools/contracts";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { fileBasename } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import {
  selectThreadGitRepositoryPath,
  useDiffPanelStore,
  type DiffPanelSelection,
} from "~/diffPanelStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getDiffLineStat, resolveFileDiffPath } from "~/lib/diffRendering";
import { featureGroups } from "./changesNavigator.logic";
import {
  guideFiles,
  matchingFiles,
  reconcileReviewMarks,
  selectedReviewFiles,
  reviewStop,
  type ReviewEntry,
} from "./changesReview.logic";
import { useReviewPins, type ReviewPin } from "./reviewPins";
import type { ChangeGrouping } from "./changesTypes";

type Modal = "overview" | "checks" | "finish" | "keys" | "reset" | { file: ReviewEntry };
interface ViewOptions {
  workspace: boolean;
  target: ComposerThreadTarget;
  loadNextFiles: (() => void) | null;
  threadRef: ScopedThreadRef | null;
  sectionId: string;
  sectionTitle: string;
  selection: DiffPanelSelection;
  /** A pin of a Git comparison is about to open; its key names the repository it was made in. */
  onGitScope: (scopeKey: string) => void;
  scopeKey: string;
  files: readonly { fileKey: string; fileDiff: FileDiffMetadata; fileVersion: number }[];
  stats: ReadonlyMap<string, ReviewDiffFileStat>;
  fileStates: ReadonlyMap<
    string,
    { error: boolean; stale: boolean; truncated: boolean; refreshing: boolean }
  >;
  resolved: boolean;
  stale: boolean;
  hideTests: boolean;
  onHideTests: (hide: boolean) => void;
  ignoreWhitespace: boolean;
  onIgnoreWhitespace: (ignore: boolean) => void;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  split: boolean;
  onSplit: (split: boolean) => void;
  collapse: (key: string, closed: boolean) => void;
  reveal: (key: string, range?: SelectedLineRange) => void;
  onChat: () => void;
  onClose: () => void;
  visible: boolean;
  incomplete: boolean;
}
const grouping = Schema.Literals(["feature", "folder", "flat"]);
const Progress = Schema.Struct({
  marks: Schema.Record(Schema.String, Schema.Number),
  finished: Schema.Boolean,
  walk: Schema.NullOr(Schema.String),
  active: Schema.NullOr(Schema.String),
  dismissed: Schema.Array(Schema.String),
});
type Progress = typeof Progress.Type;
const decodeProgress = Schema.decodeSync(Schema.fromJsonString(Progress));
const empty: Progress = { marks: {}, finished: false, active: null, walk: null, dismissed: [] };
function readProgress(name: string) {
  try {
    const value = sessionStorage.getItem(name);
    return value ? decodeProgress(value) : empty;
  } catch {
    return empty;
  }
}

function reviewSelection(thread: ScopedThreadRef, selection: DiffPanelSelection) {
  const store = useDiffPanelStore.getState();
  switch (selection.kind) {
    case "tool-call":
      store.selectToolCall(thread, selection);
      break;
    case "turn":
      store.selectTurnRepository(thread, selection.turnId, null);
      break;
    case "branch":
      store.selectBranchBaseRef(thread, selection.baseRef);
      break;
    case "unstaged":
      store.selectGitScope(thread, "unstaged");
      break;
    case "commit":
      store.selectCommit(thread, selection.sha, selectThreadGitRepositoryPath(store, thread));
      break;
  }
}

export type ChangesReview = ReturnType<typeof useChangesReview>;
export function useChangesReview(options: ViewOptions) {
  const gt = useGT();
  const { scopeKey, sectionId, sectionTitle, target, selection } = options;
  const root = useRef<HTMLDivElement>(null);
  const attachRoot = useStableCallback((node: HTMLDivElement | null) => {
    root.current = node;
  });
  const [size, measure] = useState({ width: 0, height: 0 });
  const [showTree, setShowTree] = useLocalStorage("t3code.diffFileTreeOpen", true, Schema.Boolean);
  const [width, setWidth] = useLocalStorage(
    options.workspace ? "codeqomposer.changes.inlineWidth" : "codeqomposer.changes.width",
    238,
    Schema.Number,
  );
  const [group, setGroup] = useLocalStorage(
    "codeqomposer.changes.group",
    "folder" as ChangeGrouping,
    grouping,
  );
  const [tab, setTab] = useState<"files" | "pins">("files");
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [hideReviewed, setHideReviewed] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [forceSplit, setForceSplit] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [notice, setNotice] = useState<{ message: string; undo?: (() => void) | undefined } | null>(
    null,
  );
  const pending = useRef<{
    scope: string;
    key: string;
    range?: SelectedLineRange | undefined;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const prefix = "codeqomposer.changes.v1." + composerTargetKey(target) + ":";
  const name = prefix + scopeKey;
  const [saved, setSaved] = useState(() => ({ name, value: readProgress(name) }));
  if (saved.name !== name) {
    setSaved({ name, value: readProgress(name) });
    setFocus(null);
    setShowAll(false);
    setRevealed(null);
    setQuery("");
    setSearch(false);
    setDrawer(false);
    setModal(null);
    setNotice(null);
  }
  const progress = saved.value;
  const update = (patch: Partial<Progress>) => {
    setSaved((current) =>
      current.name === name ? { name, value: { ...current.value, ...patch } } : current,
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep per-comparison progress in this browser tab across reloads
  useEffect(() => {
    if (saved.name !== name) return;
    try {
      sessionStorage.setItem(name, JSON.stringify(saved.value));
    } catch {
      /* Storage is optional. */
    }
  }, [saved, name]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the available pane, including when the workspace sidebar resizes
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const unobserve = observeResize(element, () => {
      const w = element.clientWidth,
        h = element.clientHeight;
      if (!w) return;
      measure((old) => (old.width === w && old.height === h ? old : { width: w, height: h }));
      if (w >= 740) setDrawer(false);
    });
    return () => {
      unobserve();
      clearTimeout(timer.current);
    };
  }, []);
  const notify = (message: string, undo?: () => void) => {
    clearTimeout(timer.current);
    setNotice({ message, undo });
    timer.current = setTimeout(() => setNotice(null), undo ? 5400 : 2700);
  };
  const pins = useReviewPins({
    target,
    scopeKey,
    scopeSelection: selection,
    sectionId,
    sectionTitle,
    onChange(action, note, undo) {
      update({ finished: false });
      notify(
        action === "delete"
          ? gt`Pin deleted`
          : action === "edit"
            ? gt`Pin updated`
            : gt`Feedback pinned · ${{ file: fileBasename(note.filePath) }}`,
        undo,
      );
    },
  });
  const here = pins.notes.filter((note) => note.scopeKey === scopeKey);
  const pinned = new Set(here.map((note) => note.fileKey));
  const labels = featureGroups(options.files.map((f) => resolveFileDiffPath(f.fileDiff)));
  const all: ReviewEntry[] = options.files.map(
    ({ fileDiff: diff, fileKey: key, fileVersion: version }) => {
      const path = resolveFileDiffPath(diff),
        test = isTestChangedFile(path);
      const stat = options.stats.get(path) ?? getDiffLineStat([diff]);
      const state = options.fileStates.get(path);
      const pending = diff.cacheKey?.endsWith(":pending") === true;
      const unavailable = Boolean(
        options.stale || state?.error || state?.stale || state?.truncated || state?.refreshing,
      );
      return {
        diff,
        key,
        version,
        path,
        feature: test ? gt`Tests` : labels.get(path) || gt`Project`,
        test,
        additions: stat.additions,
        deletions: stat.deletions,
        pending,
        unavailable,
        reviewed: !pending && !unavailable && progress.marks[key] === version,
        hasPins: pinned.has(key),
      };
    },
  );
  if (group === "feature") {
    const rank = (file: ReviewEntry) =>
      file.test ? 2 : /(?:^|[/\\])hooks[/\\]/.test(file.path) ? 0 : 1;
    all.sort((a, b) => rank(a) - rank(b));
  }
  const byKey = new Map(all.map((f) => [f.key, f]));
  if (saved.name === name && options.resolved && !options.incomplete && !options.stale) {
    const marks = reconcileReviewMarks(progress.marks, all);
    if (
      marks !== progress.marks ||
      (progress.finished &&
        all.some((file) => !file.pending && !file.unavailable && !file.reviewed))
    ) {
      update({ marks, finished: false });
    }
  }
  const filters = { group, query, hideReviewed, hideTests: options.hideTests, focus };
  const visible = matchingFiles(all, filters, revealed);
  const stops = guideFiles(all);
  const walkIndex = stops.findIndex((f) => f.key === progress.walk);
  const guide = walkIndex >= 0 ? stops[walkIndex] : undefined;
  const reading = guide ? [guide] : selectedReviewFiles(visible, progress.active, showAll);
  const active = reading.find((f) => f.key === progress.active) ?? reading[0];
  const read = all.filter((f) => f.reviewed).length;
  const complete = read === all.length && all.length > 0 && !options.incomplete;
  const finished = progress.finished && complete;
  const filterActive = Boolean(
    query || focus || hideReviewed || options.hideTests || options.ignoreWhitespace,
  );
  const narrow = size.width > 0 && size.width < 740;
  const treeVisible = !narrow && showTree;
  const maxWidth = Math.min(
    456,
    Math.max(242, Math.round(size.width * (options.workspace ? 0.32 : 0.36))),
  );
  const treeWidth = Math.max(225, Math.min(maxWidth, width));
  const compact = size.width > 0 && size.width - (treeVisible ? treeWidth : 0) < 740;
  const split = options.split && (!compact || forceSplit);
  const layout = (value: boolean) => {
    setForceSplit(value && compact);
    options.onSplit(value);
  };
  function show(view: Modal | null) {
    if ((view === "finish" || view === "overview") && all.length <= 8) options.loadNextFiles?.();
    setDrawer(false);
    setModal(view);
  }
  function tree(next: "files" | "pins") {
    setTab(next);
    if (narrow) setDrawer(true);
    else setShowTree(true);
  }
  function find(enabled: boolean) {
    if (enabled) {
      tree("files");
      update({ walk: null });
    } else setQuery("");
    setSearch(enabled);
  }
  function clear() {
    setFocus(null);
    setRevealed(null);
    find(false);
    setHideReviewed(false);
    if (options.hideTests) options.onHideTests(false);
    if (options.ignoreWhitespace) options.onIgnoreWhitespace(false);
  }
  function filter() {
    setRevealed(null);
    setFocus(null);
    update({ walk: null });
  }
  function jump(key: string, range?: SelectedLineRange, walk = false) {
    const file = byKey.get(key);
    if (!file) return;
    if (pins.draft && !pins.draft.text.trim() && pins.draft.fileKey !== key) pins.cancel();
    if (!visible.some((f) => f.key === key)) {
      setFocus(null);
      setQuery("");
      setRevealed(key);
    }
    update({ active: key, walk: walk ? key : null });
    setDrawer(false);
    setModal(null);
    options.collapse(key, false);
    pending.current = { scope: scopeKey, key, range };
  }
  function openPin(note: ReviewPin, edit = false) {
    const sameScope = note.scopeKey === scopeKey;
    // Narrowing a turn to one repository hides the other repositories' files, not their pins.
    const narrowed = selection.kind === "turn" && selection.repository !== undefined;
    if (sameScope && !narrowed && !byKey.has(note.fileKey)) {
      notify(gt`This patch is no longer available.`);
      return;
    }
    if (edit && !pins.edit(note)) {
      notify(gt`Save or cancel your comment first.`);
      return;
    }
    if (sameScope && byKey.has(note.fileKey)) {
      jump(note.fileKey, note.selection);
      return;
    }
    if (!options.threadRef) {
      notify(gt`This patch is no longer available.`);
      return;
    }
    pending.current = { scope: note.scopeKey, key: note.fileKey, range: note.selection };
    setDrawer(false);
    setModal(null);
    if (note.scopeSelection.kind !== "turn" && note.scopeSelection.kind !== "tool-call") {
      options.onGitScope(note.scopeKey);
    }
    reviewSelection(options.threadRef, note.scopeSelection);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal after the virtualized viewer has accepted its new files and lazy patches
  useLayoutEffect(() => {
    const request = pending.current;
    if (!request || request.scope !== scopeKey || !options.visible) return;
    const file = byKey.get(request.key);
    if (!file) {
      if (options.resolved && !options.incomplete && !options.stale) {
        pending.current = null;
      }
      return;
    }
    if (!reading.includes(file)) {
      jump(request.key, request.range);
      return;
    }
    pending.current = null;
    options.reveal(request.key, request.range);
  });
  function goGuide(index: number | null) {
    if (index === null) {
      if (active) jump(active.key);
      else update({ walk: null });
      return;
    }
    if (index === stops.length) {
      update({ walk: null });
      show("finish");
      return;
    }
    const next = stops[index];
    if (!next) return;
    if (pins.draft?.text.trim() && pins.draft.fileKey !== next.key) {
      jump(pins.draft.fileKey, pins.draft.selection);
      notify(gt`Save or cancel your comment first.`);
      return;
    }
    jump(next.key, reviewStop(next)?.range, true);
  }
  function focusFile(file: ReviewEntry) {
    setFocus(focus ? null : file.key);
    jump(file.key);
  }
  function nextFile(step: number) {
    const index = visible.findIndex((f) => f.key === active?.key);
    const next = visible[index + step];
    if (next) jump(next.key);
  }
  function unread() {
    const index = all.findIndex((f) => f.key === active?.key);
    const next = [...all.slice(index + 1), ...all.slice(0, index + 1)].find((f) => !f.reviewed);
    if (next) jump(next.key);
    else show("finish");
  }
  function mark(file: ReviewEntry) {
    if (pins.draft?.fileKey === file.key) {
      notify(gt`Save or cancel your comment first.`);
      return;
    }
    if (file.unavailable || file.pending) return;
    const marks = { ...progress.marks };
    if (file.reviewed) delete marks[file.key];
    else marks[file.key] = file.version;
    update({ marks, finished: false });
    if (!guide) options.collapse(file.key, !file.reviewed);
    if (!file.reviewed)
      notify(gt`Reviewed · ${{ file: fileBasename(file.path) }}`, () => {
        update({ marks: progress.marks, finished: false });
        options.collapse(file.key, false);
      });
    else setNotice(null);
  }
  function markAll() {
    if (pins.draft) {
      jump(pins.draft.fileKey, pins.draft.selection);
      notify(gt`Save or cancel your comment first.`);
      return;
    }
    const marks = Object.fromEntries(
      all.filter((f) => !f.pending && !f.unavailable).map((f) => [f.key, f.version]),
    );
    update({ marks, finished: false });
    notify(gt`Marked all files reviewed`, () => update({ marks: progress.marks, finished: false }));
  }
  function finish() {
    if (!complete || pins.draft) return;
    update({ finished: true });
    show(null);
    notify(gt`Review complete · Saved locally`, () => update({ finished: false }));
  }
  function reset() {
    try {
      const keys = Object.keys(sessionStorage).filter((k) => k.startsWith(prefix));
      for (const k of keys) sessionStorage.removeItem(k);
    } catch {
      /* Session state remains usable when storage is disabled. */
    }
    pins.reset();
    setSaved({ name, value: empty });
    clear();
    setTab("files");
    show(null);
    setNotice(null);
    for (const file of all) if (file.reviewed) options.collapse(file.key, false);
  }
  function ask(file: ReviewEntry) {
    const store = useComposerDraftStore.getState(),
      prompt = store.getComposerDraft(target)?.prompt ?? "";
    store.setPrompt(
      target,
      [prompt, gt`Explain the changes in ${{ path: file.path }}.`].filter(Boolean).join("\n"),
    );
    options.onChat();
  }
  function stage() {
    if (!pins.stage()) return;
    show(null);
    options.onChat();
  }
  async function copy(value: string) {
    try {
      await writeTextToClipboard(value);
      notify(gt`Copied`);
    } catch {
      notify(gt`Could not copy to the clipboard.`);
    }
  }
  const onKey = useStableCallback((e: KeyboardEvent) => {
    if (
      !options.visible ||
      e.defaultPrevented ||
      e.isComposing ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      modal ||
      drawer
    )
      return;
    if (
      document.querySelector(
        'dialog[open],[role="dialog"]:not([hidden]),[role="menu"]:not([hidden]),[role="listbox"]:not([hidden])',
      )
    )
      return;
    const element = e.composedPath()[0];
    if (
      element instanceof HTMLElement &&
      (element.matches("input,textarea,select") ||
        element.isContentEditable ||
        (!root.current?.contains(e.target as Node) && e.target !== document.body))
    )
      return;
    const actions: Record<string, () => void> = {
      "/": () => find(true),
      "?": () => show("keys"),
      p: () => tree("pins"),
      j: () => nextFile(1),
      k: () => nextFile(-1),
      n: unread,
      w: () => options.onWrap(!options.wrap),
      r: () => active && mark(active),
      f: () => active && focusFile(active),
      d: () => layout(!split),
      g: () => goGuide(guide ? null : 0),
      escape: () => {
        if (pins.draft) pins.cancel();
        else if (guide) goGuide(null);
        else if (focus || search) clear();
        else options.onClose();
      },
    };
    const run = actions[e.key.toLowerCase()];
    if (run) {
      e.preventDefault();
      e.stopPropagation();
      run();
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind review shortcuts only while the panel is visible
  useEffect(() => {
    if (!options.visible) return;
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onKey, options.visible]);
  const track = useStableCallback((key: string) => {
    if (showAll && !guide && key !== active?.key && byKey.has(key)) update({ active: key });
  });
  return {
    options,
    attachRoot,
    all,
    byKey,
    visible,
    reading,
    showAll,
    setShowAll,
    active,
    stops,
    guide,
    walkIndex,
    progress,
    read,
    complete,
    finished,
    pins,
    here,
    query,
    focus,
    hideReviewed,
    group,
    filterActive,
    drawer,
    narrow,
    treeVisible,
    treeWidth,
    maxWidth,
    tab,
    search,
    split,
    modal,
    notice,
    track,
    mark,
    markAll,
    unread,
    jump,
    openPin,
    ask,
    copy,
    find,
    clear,
    show,
    goGuide,
    focusFile,
    nextFile,
    stage,
    finish,
    reset,
    layout,
    tree,
    update,
    notify,
    dismissNotice: () => setNotice(null),
    onQuery: (q: string) => {
      filter();
      setQuery(q);
    },
    setWidth,
    setGroup,
    toggleTree: () => (narrow ? setDrawer(!drawer) : setShowTree(!showTree)),
    closeTree: () => setDrawer(false),
    toggleReviewed: () => {
      filter();
      setHideReviewed(!hideReviewed);
    },
    toggleTests: () => {
      filter();
      options.onHideTests(!options.hideTests);
    },
    toggleWhitespace: () => {
      if (pins.draft) {
        notify(gt`Save or cancel your comment first.`);
        return;
      }
      filter();
      options.onIgnoreWhitespace(!options.ignoreWhitespace);
    },
  };
}
