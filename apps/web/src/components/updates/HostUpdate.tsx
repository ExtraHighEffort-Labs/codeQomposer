import { useAtomValue } from "@effect/atom-react";
import {
  type HostUpdateOffer,
  hostUpdateHighlights,
  hostUpdateShortLabel,
  hostUpdateTitle,
  hostUpdateViewOnlyText,
} from "@t3tools/client-runtime/state/host-update";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { type M, msg, T, useGT, useLocale, useMessages } from "gt-react";
import { CircleArrowDownIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useUpdateEverythingRun } from "../sidebar/updateEverythingRun";
import { Button } from "../ui/button";
import { HostUpdateAction, HostUpdateProgress } from "./HostUpdateControls";
import { HostUpdateReview } from "./HostUpdateReview";
import { hostUpdates, useHostUpdateActions } from "./hostUpdateState";

/** The update to review from Settings and the command palette, also after Later hid its prompts. */
export function useHostUpdateReview(): {
  readonly version: string | null;
  readonly open: () => void;
} {
  const offer = useAtomValue(hostUpdates.reviewableAtom);
  return {
    version: offer === null ? null : displayedVersion(offer.version),
    open: () => {
      if (offer !== null) hostUpdates.openReview(appAtomRegistry, offer);
    },
  };
}

/** The offer on screen as a banner. An Update everything run shows its own progress instead. */
function useBannerOffer(): HostUpdateOffer | null {
  const notice = useAtomValue(hostUpdates.noticeAtom);
  return useUpdateEverythingRun() === null ? notice : null;
}

/**
 * Says that a desktop app this client can see has an update, and follows it to the restart. It also
 * hosts the review that Settings and the command palette open, so it stays mounted without an offer.
 */
export function HostUpdateBanner() {
  const m = useMessages();
  const offer = useBannerOffer();
  return (
    <>
      {/* Read out once per step. The percentage would interrupt a screen reader all through. */}
      <p role="status" className="sr-only">
        {offer === null ? null : hostUpdateTitle(offer, m)}
      </p>
      {offer === null ? null : <HostUpdateBar offer={offer} />}
      <HostUpdateReview />
    </>
  );
}

function barDetail(offer: HostUpdateOffer, locale: string, m: M): string | null {
  if (offer.problem !== null) return offer.problem.message;
  switch (offer.phase) {
    case "available":
    case "manual": {
      const highlights = hostUpdateHighlights(offer);
      return highlights.length === 0 ? null : formatConjunctionList(highlights, locale, m);
    }
    case "downloaded":
      return m(msg("Restart when your chats are done."));
    case "installing":
      return offer.machine === null
        ? m(msg("codeQomposer restarts by itself."))
        : m(msg("It disconnects while it restarts, then comes back by itself."));
    case "downloading":
      return null;
  }
}

/** One row, so a short phone screen keeps its chat. The review holds whatever does not fit. */
function HostUpdateBar({ offer }: { readonly offer: HostUpdateOffer }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const actions = useHostUpdateActions();
  const busy = offer.phase === "downloading" || offer.phase === "installing";
  const failed = offer.problem !== null;
  // The restart is the step to keep on a narrow screen. Everything else starts with the review.
  const keepsAction = offer.phase === "downloaded" && offer.canInstall && !failed;
  const detail = hostUpdateViewOnlyText(offer, m) ?? barDetail(offer, locale, m);
  return (
    <section
      aria-label={gt`codeQomposer update`}
      className={cn(
        "@container/host-update border-b",
        failed
          ? "border-error/32 bg-error-surface text-error-foreground"
          : offer.phase === "downloaded"
            ? "border-success/32 bg-success/8 text-foreground"
            : "border-warning/32 bg-warning-surface text-warning-foreground",
      )}
    >
      <div className="flex min-h-10 items-center gap-2 px-3 py-1">
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            failed ? "bg-error" : offer.phase === "downloaded" ? "bg-success" : "bg-warning",
          )}
        />
        <p className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug wrap-anywhere">
          <strong className="font-semibold">{hostUpdateTitle(offer, m)}</strong>
          {detail === null ? null : (
            <span className="hidden opacity-80 @2xl/host-update:inline"> {detail}</span>
          )}
        </p>
        <HostUpdateProgress offer={offer} />
        <div className="flex shrink-0 items-center gap-1">
          <span className={keepsAction ? "hidden @lg/host-update:flex" : "flex"}>
            <Button
              size="xs"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => actions.review(offer)}
            >
              {failed ? <T>Details</T> : <T>What’s new</T>}
            </Button>
          </span>
          <span className={keepsAction ? "flex" : "hidden @lg/host-update:flex"}>
            <HostUpdateAction offer={offer} size="xs" />
          </span>
          {busy ? null : (
            <Button size="xs" variant="ghost" onClick={() => actions.later(offer)}>
              <T context="hides an update notice until the next version">Later</T>
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** The quiet way back to an update hidden with Later, for while the sidebar is collapsed. */
export function CollapsedUpdatePill() {
  const gt = useGT();
  const m = useMessages();
  const actions = useHostUpdateActions();
  const offer = useAtomValue(hostUpdates.reviewableAtom);
  const shown = useAtomValue(hostUpdates.noticeAtom);
  // Without a notice the banner is gone, so this never repeats it.
  if (offer === null || shown !== null) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-haspopup="dialog"
      aria-label={gt`Review update ${{ version: displayedVersion(offer.version) }}`}
      onClick={() => actions.review(offer)}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-warning" />
      {hostUpdateShortLabel(offer, m)}
    </Button>
  );
}

/** The sidebar's entry to the same review. It shrinks to its icon in a narrow sidebar. */
export function HostUpdateChip({ offer }: { readonly offer: HostUpdateOffer }) {
  const m = useMessages();
  const actions = useHostUpdateActions();
  const label = hostUpdateShortLabel(offer, m);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={label}
      className="ms-auto flex size-8 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-warning/32 bg-warning-surface text-xs font-medium text-warning-foreground outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset @min-[5rem]/sidebar-update:w-full @min-[5rem]/sidebar-update:justify-start @min-[5rem]/sidebar-update:px-2.5"
      onClick={() => actions.review(offer)}
    >
      <CircleArrowDownIcon aria-hidden className="size-4 shrink-0" />
      <span className="hidden min-w-0 truncate @min-[5rem]/sidebar-update:block">{label}</span>
    </button>
  );
}
