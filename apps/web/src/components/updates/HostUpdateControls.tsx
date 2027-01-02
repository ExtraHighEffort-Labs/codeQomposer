import type { HostUpdateOffer } from "@t3tools/client-runtime/state/host-update";
import { desktopDownloadPage } from "@t3tools/shared/cliRelease";
import { T, useGT } from "gt-react";

import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Button, type ButtonSize } from "../ui/button";
import { useHostUpdateActions } from "./hostUpdateState";

/** The offer's next step, or nothing while it runs or this client may not take it. */
export function HostUpdateAction({
  offer,
  size,
}: {
  readonly offer: HostUpdateOffer;
  readonly size: ButtonSize;
}) {
  const actions = useHostUpdateActions();
  if (!offer.canInstall) return null;
  const retries = offer.problem !== null;
  switch (offer.phase) {
    case "available":
      return (
        <Button size={size} onClick={() => void actions.download(offer)}>
          {retries ? <T>Try again</T> : <T>Download</T>}
        </Button>
      );
    case "downloaded":
      return (
        <Button size={size} onClick={() => void actions.install(offer)}>
          {retries ? <T>Try again</T> : <T>Restart & install</T>}
        </Button>
      );
    case "manual":
      return (
        <Button
          size={size}
          onClick={() => void openDesktopUpdateReleaseNotes(desktopDownloadPage("latest"))}
        >
          <T>Open downloads</T>
        </Button>
      );
    case "downloading":
    case "installing":
      return null;
  }
}

/** Nothing until the host reports a number: a bar that only moves says nothing and keeps repainting. */
export function HostUpdateProgress({ offer }: { readonly offer: HostUpdateOffer }) {
  const gt = useGT();
  if (offer.phase !== "downloading" || offer.percent === null) return null;
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
      <progress
        aria-label={gt`Update download`}
        className="h-1.5 w-16 appearance-none overflow-hidden rounded-full bg-current/15 forced-colors:border sm:w-28 [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-current forced-colors:[&::-moz-progress-bar]:bg-[Highlight] [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-current forced-colors:[&::-webkit-progress-value]:bg-[Highlight]"
        max={100}
        value={offer.percent}
      />
      <span aria-hidden>{gt`${{ percent: offer.percent }}%`}</span>
    </span>
  );
}
