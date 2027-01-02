import { useAtomValue } from "@effect/atom-react";
import {
  type HostUpdateOffer,
  type HostUpdateRelease,
  hostUpdateTitle,
  hostUpdateViewOnlyText,
} from "@t3tools/client-runtime/state/host-update";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { part, plural, T, useGT, useMessages } from "gt-react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironments } from "../../state/environments";
import { getDesktopUpdateReleaseUrl, manualUpdateGuidance } from "../desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { useRestartedChats } from "../sidebar/restartedChats";
import { restartedChatsWarning } from "../sidebar/updateEverything.logic";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { HostUpdateAction, HostUpdateProgress } from "./HostUpdateControls";
import { hostUpdates, restartingHosts, useHostUpdateActions } from "./hostUpdateState";

/** What's new, what to do first, and the update itself. Mounted once, by the banner. */
export function HostUpdateReview() {
  const offer = useAtomValue(hostUpdates.reviewAtom);
  return (
    <Dialog
      open={offer !== null}
      onOpenChange={(open) => {
        if (!open) hostUpdates.closeReview(appAtomRegistry);
      }}
    >
      <DialogPopup>{offer === null ? null : <ReviewContent offer={offer} />}</DialogPopup>
    </Dialog>
  );
}

function ReviewContent({ offer }: { readonly offer: HostUpdateOffer }) {
  const gt = useGT();
  const m = useMessages();
  const actions = useHostUpdateActions();
  const current = displayedVersion(offer.currentVersion);
  const busy = offer.phase === "downloading" || offer.phase === "installing";
  const viewOnly = hostUpdateViewOnlyText(offer, m);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{hostUpdateTitle(offer, m)}</DialogTitle>
        <DialogDescription>
          {offer.machine === null
            ? gt`You’re on ${{ version: current }}.`
            : gt`${{ machine: offer.machine }} is on ${{ version: current }}.`}
        </DialogDescription>
        <OtherHosts offer={offer} />
      </DialogHeader>
      <DialogPanel>
        {offer.problem?.message ? (
          <Alert variant="error">
            <AlertDescription>{offer.problem.message}</AlertDescription>
          </Alert>
        ) : null}
        <HostUpdateProgress offer={offer} />
        {viewOnly === null ? null : <p className="text-sm">{viewOnly}</p>}
        {offer.phase === "manual" && offer.machine === null ? (
          <p className="text-sm">{m(manualUpdateGuidance)}</p>
        ) : null}
        <ReleaseNotes offer={offer} />
        {busy || viewOnly !== null ? null : <BeforeUpdating offer={offer} />}
      </DialogPanel>
      <DialogFooter className="max-sm:flex-row max-sm:justify-end">
        {busy ? (
          <Button variant="outline" onClick={() => hostUpdates.closeReview(appAtomRegistry)}>
            <T context="button, closes the dialog">Close</T>
          </Button>
        ) : offer.snoozed ? (
          <Button variant="outline" onClick={() => actions.showAgain(offer)}>
            <T>Show the notice again</T>
          </Button>
        ) : (
          <Button variant="outline" onClick={() => actions.later(offer)}>
            <T context="hides an update notice until the next version">Later</T>
          </Button>
        )}
        <HostUpdateAction offer={offer} size="default" />
      </DialogFooter>
    </>
  );
}

/** Later works per machine, so each one's update stays reachable from here. */
function OtherHosts({ offer }: { readonly offer: HostUpdateOffer }) {
  const gt = useGT();
  const offers = useAtomValue(hostUpdates.offersAtom);
  if (offers.length < 2) return null;
  const label = ({ machine }: HostUpdateOffer) => machine ?? gt`This app`;
  return (
    <Select<string>
      value={offer.host}
      onValueChange={(host) => {
        const next = offers.find((candidate) => candidate.host === host);
        if (next) hostUpdates.openReview(appAtomRegistry, next);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Machine to update`}>
        <SelectValue>{label(offer)}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {offers.map((candidate) => (
          <SelectItem key={candidate.host} value={candidate.host}>
            {label(candidate)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ReleaseNotes({ offer }: { readonly offer: HostUpdateOffer }) {
  const releaseUrl = getDesktopUpdateReleaseUrl(offer.version);
  return (
    <div className="space-y-4">
      {offer.releases.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>This release came without notes.</T>
        </p>
      ) : (
        offer.releases.map((release) => (
          <ReleaseSection
            key={release.version}
            release={release}
            isOffered={release.version === offer.version}
          />
        ))
      )}
      {releaseUrl === null ? null : (
        <Button
          size="xs"
          variant="link"
          onClick={() => void openDesktopUpdateReleaseNotes(releaseUrl)}
        >
          <T>View release on GitHub</T>
          <ExternalLinkIcon aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** Notes are plain text from another machine or a feed: never parsed as markup, never a link. */
function ReleaseSection({
  release,
  isOffered,
}: {
  readonly release: HostUpdateRelease;
  readonly isOffered: boolean;
}) {
  const gt = useGT();
  const occurrences = new Map<string, number>();
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">
        {isOffered
          ? gt`What’s new`
          : gt`Changes in ${{ version: displayedVersion(release.version) }}`}
      </h3>
      {release.intro === null ? null : (
        <p className="text-sm wrap-anywhere text-muted-foreground">{release.intro}</p>
      )}
      <ul className="space-y-1.5 empty:hidden">
        {release.notes.map((note) => {
          const line = `${note.title}\n${note.text}`;
          const occurrence = occurrences.get(line) ?? 0;
          occurrences.set(line, occurrence + 1);
          return (
            <li
              key={`${occurrence}\n${line}`}
              className="rounded-lg border bg-muted/40 px-3 py-2 text-sm wrap-anywhere"
            >
              {note.title === null ? null : (
                <strong className="block font-medium" dir="auto">
                  {note.title}
                </strong>
              )}
              <span className={note.title === null ? undefined : "text-muted-foreground"}>
                {note.text}
              </span>
            </li>
          );
        })}
      </ul>
      {release.omitted === 0 ? null : (
        <p className="text-xs text-muted-foreground">
          {gt`${plural(
            { count: release.omitted },
            {
              one: part`${{ count: release.omitted }} more change on GitHub`,
              other: part`${{ count: release.omitted }} more changes on GitHub`,
            },
          )}`}
        </p>
      )}
    </section>
  );
}

function BeforeUpdating({ offer }: { readonly offer: HostUpdateOffer }) {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const chats = restartedChatsWarning(useRestartedChats(restartingHosts(offer, environments)), m);
  return (
    <Alert variant="warning" role="note">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>Before updating, back up your data</T>
      </AlertTitle>
      <AlertDescription>
        <p>
          {gt`An update can change the local database, and an older version may not open it afterwards. Quit codeQomposer first, then copy its data folder.`}{" "}
          {offer.onWindows ? (
            <T>
              By default that is <code dir="ltr">%USERPROFILE%\.codeqomposer</code> together with{" "}
              <code dir="ltr">%APPDATA%\codeqomposer</code>.
            </T>
          ) : null}
        </p>
        {chats === null ? null : <p>{chats}</p>}
      </AlertDescription>
    </Alert>
  );
}
