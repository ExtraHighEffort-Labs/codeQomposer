import { BotIcon } from "lucide-react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { PostcardArt, postcardBackground } from "../sidebar/PostcardArt";
import type { RunGroup } from "./types";
import "../sidebar/InboxArt.css";

export function ProviderMark({
  entry,
  size = 15,
}: {
  entry: ProviderInstanceEntry | undefined;
  size?: number;
}) {
  if (!entry) return <BotIcon size={size} aria-hidden />;
  return (
    <span aria-hidden data-runs-provider="" style={{ fontSize: size / 16 + "rem" }}>
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        iconClassName="size-[1em]"
      />
    </span>
  );
}

export function RunArt({ group, kind }: { group: RunGroup; kind: "banner" | "tile" | "hero" }) {
  if (kind === "tile" || (kind === "banner" && !group.comparison)) {
    const { artwork, projectKey } = group;
    return (
      <span
        data-fi-scene={kind}
        data-postcard={postcardBackground(artwork, projectKey)}
        aria-hidden="true"
      >
        {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-runs-landscape={
        kind === "hero" || group.runs.some((run) => run.picked) ? "dusk" : "gold"
      }
    />
  );
}
