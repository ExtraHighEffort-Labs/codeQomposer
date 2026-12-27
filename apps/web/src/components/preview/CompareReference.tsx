import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  BookmarkCheckIcon,
  BookmarkIcon,
  BookmarkPlusIcon,
  BookmarkXIcon,
  CircleAlertIcon,
  ImageOffIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { announce } from "~/lib/announce";
import {
  COMPARE_REFERENCE_STORAGE_KEY,
  NO_REFERENCES,
  StoredReferences,
  findReference,
  referenceScope,
  saveReference,
} from "./CompareReference.logic";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { useAtomCommand } from "~/state/use-atom-command";
import { useCanKeepPreviewVersions, usePreviewVersionImage } from "./usePreviewVersions";
import { useVersionNames } from "./versionNames";
import "./CompareReference.css";

/**
 * The version new comparisons of a site start from, kept on this device per environment, thread
 * and site. Saving stores ids only; files, branches and tabs stay as they are. The server is told
 * too, so its storage limit never removes the reference.
 */
export function useCompareReference(
  threadRef: ScopedThreadRef,
  versions: readonly PreviewVersion[],
): {
  readonly reference: PreviewVersion | null;
  readonly save: (version: PreviewVersion | null) => boolean;
} {
  const [entries] = useLocalStorage(COMPARE_REFERENCE_STORAGE_KEY, NO_REFERENCES, StoredReferences);
  const scope = referenceScope(threadRef, versions);
  const reference = scope === null ? null : findReference(entries, scope, versions);
  const { environmentId, threadId } = threadRef;
  const canKeep = useCanKeepPreviewVersions(environmentId);
  const keep = useAtomCommand(previewVersionEnvironment.keep, { reportFailure: false });
  const unkeptId = canKeep && reference !== null && !reference.kept ? reference.id : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a reference saved before the server kept them, or released by another device, is still this device's
  useEffect(() => {
    if (unkeptId !== null)
      void keep({ environmentId, input: { threadId, id: unkeptId, kept: true } });
  }, [environmentId, keep, threadId, unkeptId]);
  return {
    reference,
    save: (version) => {
      const saved = saveReference(scope, versions, version);
      if (saved && canKeep && reference?.kept && reference.id !== version?.id)
        void keep({ environmentId, input: { threadId, id: reference.id, kept: false } });
      return saved;
    },
  };
}

type Side = "before" | "after";

const ANNOUNCEMENT = "compare-reference";

/**
 * Asks which side of the pair becomes the site's reference, at the bottom of the compare canvas
 * over the strip. Choosing saves that preference only; files and the live page stay as they are.
 */
export function CompareReference({
  threadRef,
  before,
  after,
  reference,
  onSave,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  before: PreviewVersion;
  after: PreviewVersion;
  reference: PreviewVersion | null;
  onSave: (version: PreviewVersion | null) => boolean;
  onClose: () => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const titleId = useId();
  const noteId = useId();
  const group = useId();
  const cardRef = useRef<HTMLDialogElement>(null);
  const [side, setSide] = useState<Side>("after");
  const [failed, setFailed] = useState(false);
  const picked = side === "before" ? before : after;
  const unchanged = picked.id === reference?.id;
  const elsewhere = reference !== null && reference.id !== before.id && reference.id !== after.id;

  const save = (version: PreviewVersion | null) => {
    if (!onSave(version)) {
      setFailed(true);
      announce(gt`Your reference couldn’t be saved. Try again.`, ANNOUNCEMENT);
      return;
    }
    announce(
      version === null
        ? gt`Reference cleared`
        : names.special(version)
          ? gt`${{ version: names.name(version) }} is your reference`
          : gt`Version ${{ number: version.version }} is your reference`,
      ANNOUNCEMENT,
    );
    onClose();
  };
  const pick = (next: Side) => {
    setSide(next);
    setFailed(false);
  };

  const focusOnOpen = useEffectEvent(() => {
    const card = cardRef.current;
    if (!card || card.contains(document.activeElement)) return;
    card
      .querySelector<HTMLInputElement>('[data-cmp-ref="radio"]:checked')
      ?.focus({ preventScroll: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus in as the card opens and back to its opener when it closes with focus inside or lost
  useEffect(() => {
    const card = cardRef.current;
    const opener = document.activeElement;
    focusOnOpen();
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && !card?.contains(active)) return;
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <>
      <div data-cmp-ref="scrim" aria-hidden />
      <dialog
        ref={cardRef}
        open
        data-cmp-ref="card"
        aria-labelledby={titleId}
        aria-describedby={noteId}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <form
          data-cmp-ref="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (unchanged) onClose();
            else save(picked);
          }}
        >
          <div data-cmp-ref="head">
            <h2 id={titleId} data-cmp-ref="title">
              {gt`Which version is your reference?`}
            </h2>
            <p data-cmp-ref="lede">
              {elsewhere
                ? names.special(reference)
                  ? gt`${{ version: names.name(reference) }} is your reference now.`
                  : gt`Version ${{ number: reference.version }} is your reference now.`
                : gt`New versions are compared with it.`}
            </p>
            {reference !== null && (
              <button
                type="button"
                data-cmp-ref="button"
                data-tone="quiet"
                onClick={() => save(null)}
              >
                <BookmarkXIcon aria-hidden />
                {gt`Clear reference`}
              </button>
            )}
          </div>
          <div role="radiogroup" aria-labelledby={titleId} data-cmp-ref="options">
            <ReferenceOption
              threadRef={threadRef}
              group={group}
              side="before"
              version={before}
              reference={reference}
              selected={side === "before"}
              onSelect={pick}
            />
            <ReferenceOption
              threadRef={threadRef}
              group={group}
              side="after"
              version={after}
              reference={reference}
              selected={side === "after"}
              onSelect={pick}
            />
          </div>
          <div data-cmp-ref="foot">
            <p id={noteId} data-cmp-ref="note" data-tone={failed ? "error" : undefined}>
              {failed ? <CircleAlertIcon aria-hidden /> : <ShieldCheckIcon aria-hidden />}
              <span>
                {failed
                  ? gt`Your reference couldn’t be saved. Try again.`
                  : gt`Your files stay exactly as they are. Only the comparison changes.`}
              </span>
            </p>
            <button type="button" data-cmp-ref="button" data-tone="ghost" onClick={onClose}>
              {gt`Cancel`}
            </button>
            <button type="submit" data-cmp-ref="button" data-tone="primary">
              <BookmarkCheckIcon aria-hidden />
              {unchanged
                ? names.special(picked)
                  ? gt`Keep ${{ version: names.name(picked) }}`
                  : gt`Keep Version ${{ number: picked.version }}`
                : names.special(picked)
                  ? gt`Use ${{ version: names.name(picked) }}`
                  : gt`Use Version ${{ number: picked.version }}`}
            </button>
          </div>
        </form>
        <i data-cmp-ref="notch" data-side="before" aria-hidden />
        <i data-cmp-ref="notch" data-side="after" aria-hidden />
      </dialog>
    </>
  );
}

function ReferenceOption({
  threadRef,
  group,
  side,
  version,
  reference,
  selected,
  onSelect,
}: {
  threadRef: ScopedThreadRef;
  group: string;
  side: Side;
  version: PreviewVersion;
  reference: PreviewVersion | null;
  selected: boolean;
  onSelect: (side: Side) => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const named = names.special(version) ? names.name(version) : null;
  const current = version.id === reference?.id;
  const number = version.version;
  return (
    <label data-cmp-ref="option" data-selected={selected ? "" : undefined}>
      <input
        type="radio"
        name={group}
        value={side}
        checked={selected}
        onChange={() => onSelect(side)}
        data-cmp-ref="radio"
      />
      <ReferenceThumb threadRef={threadRef} version={version} />
      <span data-cmp-ref="text">
        <span data-cmp-ref="name">
          {side === "before"
            ? gt({ context: "option: the Before version is the comparison reference" })`Save before`
            : gt({ context: "option: the After version is the comparison reference" })`Keep after`}
          {current ? (
            <span data-cmp-ref="chip" data-tone="current">
              <BookmarkIcon aria-hidden />
              {gt({ context: "the saved comparison reference" })`Current`}
            </span>
          ) : selected ? (
            <span data-cmp-ref="chip" data-tone="new">
              <BookmarkPlusIcon aria-hidden />
              {gt({ context: "the comparison reference about to be saved" })`New`}
            </span>
          ) : null}
        </span>
        <span data-cmp-ref="outcome">
          {current
            ? named === null
              ? gt`Version ${{ number }} stays the reference`
              : gt`${{ version: named }} stays the reference`
            : named === null
              ? gt`Version ${{ number }} becomes the reference`
              : gt`${{ version: named }} becomes the reference`}
        </span>
      </span>
    </label>
  );
}

function ReferenceThumb({
  threadRef,
  version,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
}) {
  const image = usePreviewVersionImage(threadRef, version.id);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const src = image.src !== null && image.src !== brokenSrc ? image.src : null;
  return (
    <span data-cmp-ref="thumb" aria-hidden>
      {src !== null ? (
        <img
          src={src}
          alt=""
          decoding="async"
          draggable={false}
          onError={() => setBrokenSrc(src)}
        />
      ) : image.loading ? null : (
        <ImageOffIcon />
      )}
    </span>
  );
}
