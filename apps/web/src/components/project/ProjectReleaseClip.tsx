import { ProjectReleaseVersion } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { DownloadIcon, FilmIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "../ui/button";
import { clipSeconds, launchHighlights, recordHighlights } from "./ProjectReleaseClip.video";

const validVersion = Schema.is(ProjectReleaseVersion);

function recordingType() {
  if (
    typeof HTMLCanvasElement === "undefined" ||
    !HTMLCanvasElement.prototype.captureStream ||
    typeof MediaRecorder === "undefined" ||
    !MediaRecorder.isTypeSupported
  ) {
    return undefined;
  }
  return ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
}

export function ProjectReleaseClip({ detail }: { detail: string }) {
  const gt = useGT();
  const { version, highlights } = launchHighlights(detail);
  const mimeType = recordingType();
  if (!validVersion(version) || !highlights.length || !mimeType) {
    return (
      <p className="mb-2 text-xs text-muted-foreground">
        {mimeType
          ? gt`No release highlights to turn into a clip. You can still copy the announcement above.`
          : gt`This browser can’t create a video. Use the announcement above or record a walkthrough in Preview.`}
      </p>
    );
  }
  return <ClipEditor key={detail} version={version} highlights={highlights} mimeType={mimeType} />;
}

function ClipEditor({
  version,
  highlights,
  mimeType,
}: {
  version: string;
  highlights: string[];
  mimeType: string;
}) {
  const gt = useGT();
  const transcript = useId();
  const active = useRef<AbortController | null>(null);
  const [clip, setClip] = useState<"idle" | "recording" | "failed" | { url: string }>("idle");
  const seconds = clipSeconds(highlights.length);
  const extension = mimeType.startsWith("video/mp4") ? "mp4" : "webm";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop capture or revoke the local preview when leaving this release
  useEffect(() => () => active.current?.abort(), []);

  function discard() {
    active.current?.abort();
    active.current = null;
    setClip("idle");
  }

  async function create() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setClip("recording");
    try {
      const blob = await recordHighlights(version, highlights, mimeType, controller.signal);
      if (controller.signal.aborted) return;
      if (blob) {
        const url = URL.createObjectURL(blob);
        controller.signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
        setClip({ url });
        return;
      }
    } catch {
      if (controller.signal.aborted) return;
    }
    active.current = null;
    setClip("failed");
  }

  return (
    <div className="mb-2 grid min-w-0 grid-cols-1 gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {typeof clip === "object" ? (
          <>
            <Button
              size="compact"
              variant="outline"
              render={
                <a
                  href={clip.url}
                  download={`highlights-${version}.${extension}`}
                  onClick={(event) => {
                    if (!event.isTrusted) event.preventDefault();
                  }}
                />
              }
            >
              <DownloadIcon aria-hidden /> {gt`Download clip`}
            </Button>
            <Button size="compact" variant="ghost" onClick={discard}>
              {gt`Discard clip`}
            </Button>
          </>
        ) : clip === "recording" ? (
          <Button size="compact" variant="outline" onClick={discard}>
            {gt`Cancel clip`}
          </Button>
        ) : (
          <Button size="compact" variant="outline" onClick={() => void create()}>
            <FilmIcon aria-hidden /> {gt`Create highlights clip`}
          </Button>
        )}
        <span className="text-muted-foreground" role="status">
          {clip === "recording"
            ? gt`Creating clip… Keep this tab visible for ${seconds} seconds.`
            : typeof clip === "object"
              ? gt`Ready · Only on this device`
              : gt`${seconds} seconds · Silent · Only on this device`}
        </span>
      </div>
      {clip === "failed" && (
        <p role="alert" className="text-destructive-foreground">
          {gt`Couldn’t finish the clip. Keep this tab visible and try again, or copy the announcement above.`}
        </p>
      )}
      {typeof clip === "object" && (
        <>
          <video
            controls
            playsInline
            muted
            width={1280}
            height={720}
            className="aspect-video h-auto w-full max-w-xl rounded-lg bg-black"
            aria-label={gt`Silent release highlights for ${version}`}
            aria-describedby={transcript}
            src={clip.url}
          />
          <p id={transcript} className="sr-only">
            {highlights.join(" · ")}
          </p>
        </>
      )}
      <p className="leading-relaxed text-muted-foreground">
        {gt`Uses the announcement text only. For a walkthrough, choose Record in Preview. The release plan lists videos tracked in release-media/.`}
      </p>
    </div>
  );
}
