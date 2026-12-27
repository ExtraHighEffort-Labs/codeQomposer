import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  HistoryIcon,
  ImageOffIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { captureFacts, nextVersionNumber, versionCardState } from "./PreviewVersionCard.logic";
import { type PreviewVersionProgress, usePreviewVersionProgress } from "./previewVersionState";
import { usePreviewVersionImage } from "./usePreviewVersions";
import { useVersionNames } from "./versionNames";
import "./PreviewVersionCard.css";

export function PreviewVersionCard({
  threadRef,
  version,
  previous,
  live,
  latest,
  onView,
  onCompare,
  onHistory,
  onOpenSeparately,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  previous: PreviewVersion | null;
  live: boolean;
  latest: boolean;
  onView: () => void;
  onCompare: (() => void) | null;
  onHistory: () => void;
  onOpenSeparately: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const names = useVersionNames();
  const named = names.special(version) ? names.name(version) : null;
  const progress = usePreviewVersionProgress(threadRef);
  const nextDesign = progress === null ? null : names.designOf(progress.runId);
  const state = versionCardState(version, live, progress);
  const showActions = state === "live" || (latest && state === "saved");
  const behind = showActions ? previous : null;
  const time = formatDayAwareTimestamp(version.createdAt, timestampFormat);
  const { sameTab, page } = captureFacts(version, previous);
  const captured = sameTab
    ? page
      ? gt`Captured ${{ time }} · same tab · ${{ page }}`
      : gt`Captured ${{ time }} · same tab`
    : page
      ? gt`Captured ${{ time }} · ${{ page }}`
      : gt`Captured ${{ time }}`;
  return (
    <article aria-labelledby={titleId} data-chat-version="card" data-state={state}>
      <div data-chat-version="row">
        <div data-chat-version="media" data-stacked={behind ? "" : undefined}>
          <button
            type="button"
            data-chat-version="view"
            aria-label={
              named === null
                ? gt`View Version ${{ number: version.version }}`
                : gt`View ${{ version: named }}`
            }
            onClick={onView}
          />
          {behind ? <VersionShot threadRef={threadRef} version={behind} place="back" /> : null}
          <VersionShot threadRef={threadRef} version={version} place={behind ? "front" : null} />
        </div>
        <div data-chat-version="body">
          <h3 data-chat-version="title" id={titleId}>
            <span data-chat-version="name">
              {named ?? gt`Version ${{ number: version.version }}`}
            </span>
            {state === "live" || state === "holding" ? (
              <span data-chat-version="chip" data-tone="live">
                {behind ? gt`Live in preview` : gt`In preview`}
              </span>
            ) : (
              <span data-chat-version="chip" data-tone="quiet">
                <CheckIcon aria-hidden="true" />
                {state === "kept"
                  ? gt`Last working version`
                  : gt({ context: "a preview version kept for later" })`Saved`}
              </span>
            )}
          </h3>
          <p data-chat-version="meta">
            <span>{captured}</span>
          </p>
          {state === "holding" ? (
            <p data-chat-version="meta" data-tone="ok">
              <ShieldCheckIcon aria-hidden="true" />
              <span>
                {nextDesign === null
                  ? gt`Stays on screen until Version ${{ number: nextVersionNumber(version) }} is ready`
                  : gt`Stays on screen until the live preview from D${{ number: nextDesign }} is ready`}
              </span>
            </p>
          ) : state === "saved" ? null : (
            <p data-chat-version="meta" data-tone="ok">
              <CircleCheckIcon aria-hidden="true" />
              <span>{gt`Page loaded successfully`}</span>
            </p>
          )}
          {showActions ? (
            <div data-chat-version="actions">
              {behind && onCompare ? (
                <Button size="sm" onClick={onCompare}>
                  <GitCompareArrowsIcon aria-hidden="true" />
                  {gt`Compare changes`}
                </Button>
              ) : null}
              <InlineButton touchTarget="padded" onClick={onHistory}>
                <HistoryIcon aria-hidden="true" className="size-3.5" />
                {gt({ context: "opens the list of saved preview versions" })`History`}
              </InlineButton>
              {behind ? null : (
                <InlineButton touchTarget="padded" onClick={onOpenSeparately}>
                  <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
                  {gt`Open separately`}
                </InlineButton>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/** The next version's progress, shown in the composer dock until it is saved or dismissed. */
export function PreviewVersionStatus({
  threadRef,
  progress,
}: {
  threadRef: ScopedThreadRef;
  progress: PreviewVersionProgress;
}) {
  const gt = useGT();
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const { number, previous, status, message, retry, openTerminal } = progress;
  const names = useVersionNames();
  const design = names.designOf(progress.runId);
  const named = names.building(progress.runId, number);
  const kept = previous && names.special(previous) ? names.name(previous) : null;
  const moment = `${progress.runId}:${status}`;
  const last = useRef({ moment, failed: status === "failed" });
  const speak = useEffectEvent((failedBefore: boolean) => {
    if (status === "failed") {
      announce(
        named !== null
          ? message
            ? gt`${{ version: named }} wasn’t saved. ${{ message }}`
            : gt`${{ version: named }} wasn’t saved`
          : message
            ? gt`Version ${{ number }} wasn’t saved. ${{ message }}`
            : gt`Version ${{ number }} wasn’t saved`,
        "preview-version-status",
      );
    } else if (failedBefore) {
      announce(
        design === null
          ? gt`Building Version ${{ number }}`
          : gt`Making live preview from Design D${{ number: design }}`,
        "preview-version-status",
      );
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speak a failure or retry that happens while the conversation is open, not the state found on opening it
  useEffect(() => {
    const before = last.current;
    if (before.moment === moment) return;
    last.current = { moment, failed: status === "failed" };
    speak(before.failed);
  }, [moment, status]);
  return (
    <div
      ref={root}
      role="group"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-chat-version="status"
      data-state={status}
    >
      {status === "building" ? (
        <div data-chat-version="row">
          <div data-chat-version="media">
            <div data-chat-version="shot" data-place="sketch">
              <BuildingSketch />
              <span data-chat-version="number" aria-hidden="true">
                {design === null ? gt`V${{ number }}` : gt`Live ${{ number }}`}
              </span>
            </div>
          </div>
          <div data-chat-version="body">
            <p data-chat-version="title" id={titleId}>
              <span data-chat-version="name">
                {design === null
                  ? gt`Version ${{ number }}`
                  : gt`Making live preview from Design D${{ number: design }}…`}
              </span>
              {design === null ? (
                <span data-chat-version="chip" data-tone="building">
                  <Spinner aria-hidden="true" />
                  {gt({ context: "a preview version whose page is being built" })`Building`}
                </span>
              ) : null}
            </p>
            <p data-chat-version="meta" data-wrap="">
              {design === null ? null : <Spinner aria-hidden="true" />}
              <span>{message ?? gt`Waiting for the page checks`}</span>
            </p>
          </div>
        </div>
      ) : (
        <div data-chat-version="failure">
          <p data-chat-version="error-title" id={titleId}>
            <TriangleAlertIcon aria-hidden="true" />
            {named === null
              ? gt`Version ${{ number }} wasn’t saved`
              : gt`${{ version: named }} wasn’t saved`}
          </p>
          {previous ? (
            <p data-chat-version="error-text">
              {kept === null
                ? gt`Version ${{ number: previous.version }} stays in Preview so you can keep reviewing it.`
                : gt`${{ version: kept }} stays in Preview so you can keep reviewing it.`}
            </p>
          ) : null}
          {message ? (
            <p data-chat-version="log">
              <XIcon aria-hidden="true" />
              <span>{message}</span>
            </p>
          ) : null}
          <div data-chat-version="error-actions">
            {retry ? (
              <Button
                onClick={() => {
                  // Retry replaces this button with the building state; keep focus in the panel.
                  root.current?.focus({ preventScroll: true });
                  retry();
                }}
              >
                <RotateCcwIcon aria-hidden="true" />
                {gt`Retry`}
              </Button>
            ) : null}
            {openTerminal ? (
              <Button variant="outline" onClick={openTerminal}>
                {gt`Open terminal`}
              </Button>
            ) : null}
            <span data-chat-version="none">
              <CircleSlashIcon aria-hidden="true" />
              {gt`No new version`}
            </span>
          </div>
          {previous ? <KeptVersion threadRef={threadRef} version={previous} /> : null}
        </div>
      )}
    </div>
  );
}

function KeptVersion({
  threadRef,
  version,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const names = useVersionNames();
  const time = formatDayAwareTimestamp(version.createdAt, timestampFormat);
  return (
    <div data-chat-version="kept">
      <div data-chat-version="media">
        <VersionShot threadRef={threadRef} version={version} place={null} />
      </div>
      <div data-chat-version="kept-body">
        <p data-chat-version="kept-name">{names.name(version)}</p>
        <p data-chat-version="kept-meta">{gt`Captured ${{ time }}`}</p>
      </div>
      <span data-chat-version="chip" data-tone="ok">
        <ShieldCheckIcon aria-hidden="true" />
        {gt`Saved preview`}
      </span>
    </div>
  );
}

function VersionShot({
  threadRef,
  version,
  place,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  place: "front" | "back" | null;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const image = usePreviewVersionImage(threadRef, version.id);
  const back = place === "back";
  return (
    <div data-chat-version="shot" data-place={place ?? undefined}>
      {image.src ? (
        <img src={image.src} alt="" decoding="async" />
      ) : image.loading ? (
        <Skeleton className="size-full" />
      ) : back ? (
        <ImageOffIcon aria-hidden="true" data-chat-version="missing" />
      ) : (
        <ImageOffIcon
          role="img"
          aria-label={gt`This screenshot couldn’t be shown.`}
          data-chat-version="missing"
        />
      )}
      {back ? null : (
        <span data-chat-version="number" aria-hidden="true">
          {names.tag(version)}
        </span>
      )}
      {image.error && !back ? (
        <span data-chat-version="retry">
          <Button
            size="micro"
            variant="outline"
            aria-label={
              names.special(version)
                ? gt`Retry ${{ version: names.name(version) }} screenshot`
                : gt`Retry Version ${{ number: version.version }} screenshot`
            }
            onClick={image.retry}
          >
            {gt`Retry`}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

/** A page taking shape: no real picture exists until the version is saved. */
function BuildingSketch() {
  return (
    <svg viewBox="0 0 128 80" aria-hidden="true" focusable="false">
      <rect data-part="frame" x="3.5" y="3.5" width="121" height="56" rx="3" />
      <rect data-part="picture" x="78" y="12" width="36" height="38" rx="3" />
      <rect data-part="line" x="11" y="15" width="46" height="7" rx="2" />
      <rect data-part="line" x="11" y="25" width="56" height="7" rx="2" />
      <rect data-part="action" x="11" y="38" width="26" height="7" rx="3.5" />
      <rect data-part="block" x="3" y="65" width="38" height="11" rx="2" />
      <rect data-part="block" x="45" y="65" width="38" height="11" rx="2" />
      <rect data-part="block" x="87" y="65" width="38" height="11" rx="2" />
    </svg>
  );
}
