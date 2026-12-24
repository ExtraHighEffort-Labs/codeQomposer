import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useEffect, useState } from "react";
import { createStore, useStore } from "zustand";

import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import type { DiffPanelSelection } from "~/diffPanelStore";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { createDeferredStorage, type StateStorage } from "~/lib/storage";
import {
  buildDiffReviewComment,
  ReviewCommentContextSchema,
  type ReviewCommentContext,
} from "~/reviewCommentContext";

import { nextFileCommentId } from "../files/fileCommentAnnotations";

interface PinScope {
  scopeKey: string;
  scopeSelection: DiffPanelSelection;
  sectionId: string;
  sectionTitle: string;
}

export interface ReviewPin extends ReviewCommentContext {
  readonly fileKey: string;
  readonly scopeKey: string;
  readonly scopeSelection: DiffPanelSelection;
  readonly selection: NonNullable<ReviewCommentContext["selection"]>;
}

export function formatReviewPinRange(selection: ReviewPin["selection"], resolve: MessageResolver) {
  const { start, end, side, endSide } = selection;
  const before = resolve(msg("Before")),
    after = resolve(msg("After"));
  if (side !== endSide) {
    return resolve(
      msg`${{ startSide: side === "deletions" ? before : after }} ${{ start }} to ${{ endSide: endSide === "deletions" ? before : after }} ${{ end }}`,
    );
  }
  const label = side === "deletions" ? before : after;
  return start === end
    ? resolve(msg`${{ side: label }} · Line ${{ line: start }}`)
    : resolve(
        msg`${{ side: label }} · Lines ${{ start: Math.min(start, end) }}–${{ end: Math.max(start, end) }}`,
      );
}

interface ReviewPinOptions extends PinScope {
  target: ComposerThreadTarget;
  onChange?: (action: "create" | "edit" | "delete", note: ReviewPin, undo: () => void) => void;
}

interface PinStart {
  fileDiff: FileDiffMetadata;
  fileKey: string;
  range: SelectedLineRange;
  text?: string;
}

const isPin = Schema.is(
  Schema.Struct({
    ...ReviewCommentContextSchema.fields,
    fileKey: Schema.String,
    scopeKey: Schema.String,
    scopeSelection: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("branch"), baseRef: Schema.NullOr(Schema.String) }),
      Schema.Struct({ kind: Schema.Literal("unstaged") }),
      Schema.Struct({
        kind: Schema.Literal("commit"),
        sha: Schema.String,
        baseRef: Schema.NullOr(Schema.String),
      }),
      Schema.Struct({
        kind: Schema.Literal("turn"),
        turnId: RunId,
        filePath: Schema.NullOr(Schema.String),
        revealRequestId: Schema.Number,
      }),
      Schema.Struct({
        kind: Schema.Literal("tool-call"),
        threadId: ThreadId,
        itemId: TurnItemId,
        revision: Schema.String,
      }),
    ]),
  }),
);

interface Session {
  notes: readonly ReviewPin[];
  drafts: readonly ReviewPin[];
  staged: readonly string[];
}

const empty: Session = { notes: [], drafts: [], staged: [] };

function readSession(raw: string | null): Session {
  if (!raw) return empty;
  const data: unknown = JSON.parse(raw);
  if (
    typeof data !== "object" ||
    !data ||
    !("notes" in data) ||
    !("drafts" in data) ||
    !("staged" in data)
  )
    return empty;
  const pins = (items: unknown) =>
    Array.isArray(items)
      ? items.filter((entry): entry is ReviewPin => isPin(entry) && entry.selection !== undefined)
      : [];
  return {
    notes: pins(data.notes),
    drafts: pins(data.drafts),
    staged: Array.isArray(data.staged)
      ? data.staged.filter((id): id is string => typeof id === "string")
      : [],
  };
}

function pinContext({
  fileKey: _file,
  scopeKey: _key,
  scopeSelection: _selection,
  ...comment
}: ReviewPin): ReviewCommentContext {
  return comment;
}

export function createReviewPinSession(key: string, storage?: StateStorage) {
  const name = "codeqomposer.review-pins.v1." + key;
  let initial = empty;
  try {
    storage ??= window.sessionStorage;
    const raw = storage.getItem(name);
    initial = readSession(typeof raw === "string" ? raw : null);
  } catch {
    // Private windows can disable session storage. Drafts still work in memory.
  }
  const store = createStore<Session>(() => initial);
  const persist = createDeferredStorage<Session>(
    {
      getItem: () => null,
      setItem: (k, v) => {
        try {
          storage?.setItem(k, v);
        } catch {
          /* Storage quota exhausted. Keep the in-memory review. */
        }
      },
      removeItem: (k) => storage?.removeItem(k),
    },
    JSON.stringify,
  );
  store.subscribe((state) => persist.setItem(name, state));

  function bind({ target, onChange, ...scope }: ReviewPinOptions, state = store.getState()) {
    const active = (note: ReviewPin) => note.scopeKey === scope.scopeKey;
    const current = () => store.getState().drafts.find(active);
    const replaceDraft = (draft: ReviewPin | null, scopeKey = scope.scopeKey) => {
      const drafts = store.getState().drafts.filter((entry) => entry.scopeKey !== scopeKey);
      if (draft) drafts.push(draft);
      store.setState({ drafts });
    };
    const update = (note: ReviewPin, action: "create" | "edit" | "delete") => {
      const before = store.getState().notes;
      const notes =
        action === "delete"
          ? before.filter((n) => n.id !== note.id)
          : action === "edit"
            ? before.map((n) => (n.id === note.id ? note : n))
            : [...before, note];
      const drafts = store.getState().drafts.filter((n) => n.id !== note.id);
      store.setState({ notes, drafts });
      const undo = () => {
        if (store.getState().notes === notes) store.setState({ notes: before });
      };
      onChange?.(action, note, undo);
      return undo;
    };
    const restore = (note: ReviewPin) => {
      if (!store.getState().notes.some((n) => n.id === note.id)) {
        store.setState({ notes: [...store.getState().notes, note] });
      }
    };
    return {
      ...scope,
      notes: state.notes,
      draft: state.drafts.find(active) ?? null,
      begin({ fileDiff, fileKey, range, text = "" }: PinStart) {
        if (current()?.text.trim()) return false;
        const comment = buildDiffReviewComment({
          id: nextFileCommentId(),
          sectionId: scope.sectionId,
          sectionTitle: scope.sectionTitle,
          filePath: resolveFileDiffPath(fileDiff),
          fileDiff,
          range,
          text,
        });
        if (!comment?.selection) return false;
        replaceDraft({ ...comment, ...scope, selection: comment.selection, fileKey });
        return true;
      },
      edit(note: ReviewPin) {
        const editing = store.getState().drafts.find((n) => n.scopeKey === note.scopeKey);
        if (editing?.id === note.id) return true;
        if (editing?.text.trim()) return false;
        replaceDraft(note, note.scopeKey);
        return true;
      },
      change(text: string) {
        const draft = current();
        if (draft) replaceDraft({ ...draft, text });
      },
      save(text: string) {
        const draft = current();
        if (!draft || !text.trim()) return;
        return update(
          { ...draft, text: text.trim() },
          store.getState().notes.some((n) => n.id === draft.id) ? "edit" : "create",
        );
      },
      /** Adds the lines to the chat draft right away, with or without a note, instead of pinning. */
      quote(text: string) {
        const draft = current();
        if (!draft) return;
        useComposerDraftStore
          .getState()
          .addReviewComment(target, { ...pinContext(draft), text: text.trim() });
        replaceDraft(null);
      },
      cancel: () => replaceDraft(null),
      remove(id: string) {
        const note = store.getState().notes.find((n) => n.id === id);
        if (note) return update(note, "delete");
      },
      restore,
      stage(introduction?: string) {
        const { notes, staged } = store.getState();
        if (current() || !notes.length || !composerTargetKey(target)) return false;
        const composer = useComposerDraftStore.getState();
        const managed = new Set([...staged, ...notes.map((n) => n.id)]);
        const existing = composer.getComposerDraft(target);
        if (!existing?.prompt.trim()) {
          composer.setPrompt(
            target,
            introduction?.trim() || mSource(msg("Please address my pinned feedback.")),
          );
        }
        const other = (existing?.reviewComments ?? []).filter((n) => !managed.has(n.id));
        composer.setReviewComments(target, [...other, ...notes.map(pinContext)]);
        store.setState({ staged: notes.map((n) => n.id) });
        return true;
      },
      reset: () => store.setState(empty),
    };
  }
  return { key, store, bind, flush: persist.flush };
}

export function useReviewPins(options: ReviewPinOptions) {
  const key = composerTargetKey(options.target);
  const [session, setSession] = useState(() => createReviewPinSession(key));
  if (session.key !== key) setSession(createReviewPinSession(key));
  const state = useStore(session.store);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flush pending tab-local writes before reload or changing threads
  useEffect(() => {
    window.addEventListener("pagehide", session.flush);
    return () => {
      window.removeEventListener("pagehide", session.flush);
      session.flush();
    };
  }, [session]);
  return session.bind(options, state);
}
export type ReviewPins = ReturnType<typeof useReviewPins>;
