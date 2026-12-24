import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronDown,
  ChevronUp,
  CircleSlash,
  ExternalLink,
  GitCompareArrows,
  History,
  ImageOff,
  MapPinPlus,
  RotateCcw,
  ShieldCheck,
  Undo2,
  X,
} from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { frameSize } from "./FrameReview";
import { versionPage } from "./PreviewVersionViewer.logic";
import { usePreviewVersionImage } from "./usePreviewVersions";
import "./PreviewVersionViewer.css";

export function PreviewVersionBadge({
  version,
  expanded,
  onClick,
}: {
  version: PreviewVersion;
  expanded: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-version-badge="live"
      aria-expanded={expanded}
      onClick={onClick}
      aria-label={gt`Version ${{ number: version.version }} · Live · Version history`}
    >
      {gt`V${{ number: version.version }} · Live`}
      <Chevron aria-hidden size={13} />
    </button>
  );
}

function VersionFrame({
  version,
  loading,
  children,
}: {
  version: PreviewVersion;
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <div className="cq-frame-field">
      <div
        className="cq-still"
        style={frameSize(version)}
        data-version-loading={loading ? "" : undefined}
      >
        {children}
      </div>
    </div>
  );
}

function VersionError({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail: string | null;
  onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <div data-version-error="">
      <ImageOff />
      <p role="alert">
        <b>{title}</b>
        {detail}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCcw />
        {gt`Retry`}
      </Button>
    </div>
  );
}

export function PreviewVersionViewer({
  threadRef,
  version,
  mode,
  hasLive = true,
  onClose,
  onOpenSeparately,
  onPin,
  resume,
  onCompare,
  onHistory,
  historyOpen,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  mode: "view" | "building" | "failed";
  hasLive?: boolean | undefined;
  onClose: () => void;
  onOpenSeparately?: (() => void) | undefined;
  onPin?: ((src: string) => void) | undefined;
  resume?: boolean;
  onCompare?: (() => void) | undefined;
  onHistory?: () => void;
  historyOpen?: boolean;
}) {
  const gt = useGT();
  const titleId = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const image = usePreviewVersionImage(threadRef, version.id);
  const number = String(version.version);
  const time = formatDayAwareTimestamp(version.createdAt, timestampFormat);
  let stage: ReactNode;
  let loading = false;
  const page = versionPage(version);
  const banner =
    mode === "building"
      ? {
          icon: <ShieldCheck />,
          title: gt`Version ${{ number }} stays on screen`,
          detail: gt`Until Version ${{ next: String(version.version + 1) }} is ready.`,
          safe: false,
        }
      : mode === "failed"
        ? {
            icon: <CircleSlash />,
            title: gt`No new version`,
            detail: gt`Version ${{ number }} stays on screen so you can still review it.`,
            safe: false,
          }
        : {
            icon: <History />,
            title: gt`Viewing Version ${{ number }}`,
            detail: gt`Captured ${{ time }}. Your files stay unchanged.`,
            safe: true,
          };
  if (image.src) {
    stage = (
      <VersionFrame version={version} loading={false}>
        <img
          src={image.src}
          alt={gt`Version ${{ number }} of ${{ page: (page.origin ?? "") + page.path }}, captured ${{ time }}`}
          draggable={false}
          decoding="async"
        />
      </VersionFrame>
    );
  } else if (image.error) {
    stage = (
      <VersionError
        title={gt`Couldn't show ${{ version: gt`Version ${{ number }}` }}`}
        detail={image.error}
        onRetry={image.retry}
      />
    );
  } else {
    loading = true;
    stage = (
      <VersionFrame version={version} loading>
        <span>{gt`Loading Version ${{ number }}…`}</span>
      </VersionFrame>
    );
  }

  return (
    <div data-version-viewer="" data-version-mode={mode} role="group" aria-labelledby={titleId}>
      <div data-version-stage="" aria-busy={loading || undefined}>
        {stage}
      </div>
      <div data-version-banner="">
        <span data-version-banner-icon="">{banner.icon}</span>
        <p role="status">
          <b id={titleId}>{banner.title}</b>
          <small>
            {banner.safe && <ShieldCheck />}
            <span>{banner.detail}</span>
          </small>
        </p>
        {onPin && image.src && (
          <Button
            variant="outline"
            size="sm"
            data-feedback-launch=""
            onClick={() => image.src && onPin(image.src)}
            aria-label={resume ? gt`Resume notes` : gt`Pin feedback`}
          >
            <MapPinPlus />
            <span data-version-label="secondary">
              {resume ? gt`Resume notes` : gt`Pin feedback`}
            </span>
          </Button>
        )}
        {onHistory && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onHistory}
            aria-label={gt`Version history`}
            aria-expanded={historyOpen}
          >
            <History />
          </Button>
        )}
        {onCompare && (
          <Button variant="outline" size="sm" onClick={onCompare} aria-label={gt`Compare changes`}>
            <GitCompareArrows />
            <span data-version-label="secondary">{gt`Compare changes`}</span>
          </Button>
        )}
        {onOpenSeparately && (
          <Button
            variant="outline"
            size="sm"
            onClick={onOpenSeparately}
            aria-label={gt`Open separately`}
          >
            <ExternalLink />
            <span data-version-label="secondary">{gt`Open separately`}</span>
          </Button>
        )}
        {hasLive ? (
          <Button
            variant={banner.safe ? "you" : "outline"}
            size="sm"
            onClick={onClose}
            aria-label={gt`Back to live`}
          >
            <Undo2 />
            <span data-version-label="primary">{gt`Back to live`}</span>
          </Button>
        ) : (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={gt`Close`}>
            <X />
          </Button>
        )}
      </div>
    </div>
  );
}
