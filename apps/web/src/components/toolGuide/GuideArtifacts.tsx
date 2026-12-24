/* oxlint-disable shadcn/no-unknown-classes -- Approved ToolGuide.css supplies ax-* and ap-* classes. */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Equal,
  Eye,
  FileImage,
  FileText,
  ImageOff,
  Maximize2,
  MessageSquareText,
  Minus,
  Plus,
  RotateCw,
  Send,
  Wrench,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { namedClipboardTarget, writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { formatBytes } from "../../lib/formatBytes";
import { observeResize } from "../../lib/observeResize";
import { ClaudeAI, OpenAI } from "../Icons";
import { toastManager } from "../ui/toast";
import { type GuideActivity, type GuideArtifact, useToolGuide } from "./guide";
import {
  type GuideArtifactFilter,
  artifactDownloadFilename,
  authorProviderMark,
  buildSafeHtmlPreviewDocument,
  computeLineDiff,
  countArtifactGroups,
  filterArtifactGroups,
  findPreviousVersion,
  findSourceActivity,
  formatShortTime,
  groupArtifacts,
  isArtifactImage,
  isSafeDataMediaUrl,
  isSvgArtifact,
  libraryKind,
  mimeShortLabel,
  normalizeMime,
  noteThumbnailLines,
  parseNoteBlocks,
  savedName,
  summarizeDiff,
} from "./GuideArtifacts.logic";
import { readGuideArtifact } from "./useGuideArtifacts";
import "./GuideArtifacts.css";

interface LoadedArtifactContent {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly text: string | null;
  readonly objectUrl: string | null;
  readonly mime: string;
  readonly bytes: number | null;
  readonly error: string | null;
}

const THUMB_FRAME_WIDTH = 420;
const THUMB_FRAME_HEIGHT = 315;

function useLazyVisible() {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe thumbnail visibility so offscreen items defer readGuideArtifact until scrolled near view.
  useEffect(() => {
    if (visible) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return { ref, visible };
}

function useGuideArtifactContent(
  ref: ScopedThreadRef,
  artifact: GuideArtifact | null,
  enabled: boolean,
  retryToken = 0,
): LoadedArtifactContent {
  const gt = useGT();
  const m = useMessages();
  const inlinePreviewOrNote =
    artifact !== null && artifact.kind !== "image" && artifact.text !== null;
  const inlineImageDataUrl =
    artifact !== null &&
    artifact.kind === "image" &&
    artifact.text !== null &&
    artifact.attachmentId === null &&
    artifact.previewId === null &&
    isSafeDataMediaUrl(artifact.text, "img");
  const requestKey =
    artifact === null
      ? ""
      : `${ref.environmentId}:${ref.threadId}:${artifact.id}:${artifact.version}:${artifact.attachmentId ?? ""}:${artifact.previewId ?? ""}:${artifact.mime}:${artifact.kind}:${retryToken}`;

  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly status: "ready" | "error";
    readonly text: string | null;
    readonly objectUrl: string | null;
    readonly mime: string;
    readonly bytes: number | null;
    readonly error: string | null;
  } | null>(null);

  const needsLoad =
    artifact !== null &&
    enabled &&
    artifact.mime !== "application/pdf" &&
    !inlinePreviewOrNote &&
    !inlineImageDataUrl;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load artifact bytes from readGuideArtifact and revoke created object URLs on change or unmount.
  useEffect(() => {
    if (!needsLoad || !artifact) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    const targetKey = requestKey;

    const finishWithBlob = async (blob: Blob) => {
      const resolvedMime = normalizeMime(blob.type) || normalizeMime(artifact.mime);
      if (artifact.kind === "image" || resolvedMime.startsWith("image/")) {
        const displayBlob =
          blob.type.length > 0 || !resolvedMime.startsWith("image/")
            ? blob
            : new Blob([blob], { type: resolvedMime });
        createdUrl = URL.createObjectURL(displayBlob);
        if (cancelled) {
          URL.revokeObjectURL(createdUrl);
          createdUrl = null;
          return;
        }
        setLoaded({
          key: targetKey,
          status: "ready",
          text: null,
          objectUrl: createdUrl,
          mime: resolvedMime || artifact.mime,
          bytes: blob.size,
          error: null,
        });
        return;
      }
      const text = await blob.text();
      if (cancelled) return;
      setLoaded({
        key: targetKey,
        status: "ready",
        text,
        objectUrl: null,
        mime: resolvedMime || artifact.mime,
        bytes: blob.size,
        error: null,
      });
    };

    const load = async () => {
      try {
        if (
          artifact.kind === "image" &&
          artifact.text !== null &&
          artifact.attachmentId === null &&
          artifact.previewId === null &&
          (isSvgArtifact(artifact) || artifact.text.trimStart().startsWith("<svg"))
        ) {
          await finishWithBlob(new Blob([artifact.text], { type: "image/svg+xml" }));
          return;
        }
        const blob = await readGuideArtifact(ref, artifact);
        await finishWithBlob(blob);
      } catch (cause) {
        if (cancelled) return;
        setLoaded({
          key: targetKey,
          status: "error",
          text: null,
          objectUrl: null,
          mime: artifact.mime,
          bytes: artifact.bytes,
          error: thrownErrorMessage(cause, m) ?? gt`Could not load this artifact.`,
        });
      }
    };

    void load();

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [artifact, gt, m, needsLoad, ref, requestKey]);

  if (!artifact) {
    return { status: "idle", text: null, objectUrl: null, mime: "", bytes: null, error: null };
  }
  if (inlinePreviewOrNote) {
    return {
      status: "ready",
      text: artifact.text,
      objectUrl: null,
      mime: artifact.mime,
      bytes: artifact.bytes,
      error: null,
    };
  }
  if (inlineImageDataUrl) {
    return {
      status: "ready",
      text: null,
      objectUrl: artifact.text,
      mime: artifact.mime,
      bytes: artifact.bytes,
      error: null,
    };
  }
  if (!enabled || artifact.mime === "application/pdf") {
    return {
      status: "idle",
      text: null,
      objectUrl: null,
      mime: artifact.mime,
      bytes: artifact.bytes,
      error: null,
    };
  }
  if (loaded && loaded.key === requestKey) {
    return {
      status: loaded.status,
      text: loaded.text,
      objectUrl: loaded.objectUrl,
      mime: loaded.mime,
      bytes: loaded.bytes,
      error: loaded.error,
    };
  }
  return {
    status: "loading",
    text: null,
    objectUrl: null,
    mime: artifact.mime,
    bytes: artifact.bytes,
    error: null,
  };
}

function useScaledThumbTransform(enabled: boolean) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [scale, setScale] = useState(0.2);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the thumbnail wrapper to scale the fixed-width sandboxed HTML preview iframe cleanly.
  useEffect(() => {
    if (!enabled) return;
    const node = ref.current;
    if (!node) return;
    const update = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      setScale(Math.max(rect.width / THUMB_FRAME_WIDTH, rect.height / THUMB_FRAME_HEIGHT));
    };
    update();
    return observeResize(node, update);
  }, [enabled]);

  return { ref, scale };
}

function AuthorMark({ author, size = 13 }: { readonly author: string; readonly size?: number }) {
  const provider = authorProviderMark(author);
  if (provider === "claude") {
    return <ClaudeAI className="ap-mk" width={size} height={size} aria-hidden="true" />;
  }
  if (provider === "codex") {
    return <OpenAI className="ap-mk" width={size} height={size} aria-hidden="true" />;
  }
  return <FileText size={size} aria-hidden="true" />;
}

function GullsEngraving() {
  return (
    <svg data-guide-gulls="" width="38" height="16" viewBox="0 0 38 16" aria-hidden="true">
      <path
        d="M2 9q4-5 7-1q3-4 7 1"
        fill="none"
        stroke="currentColor"
        strokeWidth={0.9}
        strokeOpacity={0.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 5q3-3.6 5.4-.7q2.4-2.9 5.4.7"
        fill="none"
        stroke="currentColor"
        strokeWidth={0.8}
        strokeOpacity={0.55}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M27 13q2-2.3 3.6-.4q1.6-1.9 3.6.4"
        fill="none"
        stroke="currentColor"
        strokeWidth={0.7}
        strokeOpacity={0.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function useFormatLabel() {
  const gt = useGT();
  return (mime: string | null | undefined, kind: GuideArtifact["kind"]) => {
    const label = mimeShortLabel(mime);
    if (label) return label;
    if (kind === "preview") return gt`HTML`;
    if (kind === "image") return gt`Image`;
    return gt`Note`;
  };
}

function useKindLabels() {
  const gt = useGT();
  return (artifact: GuideArtifact) => {
    if (artifact.previewId !== null) return gt`Website capture`;
    if (libraryKind(artifact) === "document") return gt`Document`;
    if (artifact.kind === "preview") return gt`HTML preview`;
    if (artifact.kind === "image") return gt`Image`;
    return gt`Notes`;
  };
}

function SafeHtmlFrame({
  html,
  label,
  thumbnail = false,
  scale = 1,
}: {
  readonly html: string;
  readonly label: string;
  readonly thumbnail?: boolean;
  readonly scale?: number;
}) {
  const srcDoc = buildSafeHtmlPreviewDocument(html);
  return (
    <iframe
      data-guide-preview-frame={thumbnail ? undefined : ""}
      data-guide-thumb-frame={thumbnail ? "" : undefined}
      title={label}
      srcDoc={srcDoc}
      sandbox=""
      referrerPolicy="no-referrer"
      loading="lazy"
      tabIndex={thumbnail ? -1 : undefined}
      style={thumbnail ? { transform: `scale(${scale})` } : undefined}
    />
  );
}

function SafeNoteContent({ text }: { readonly text: string }) {
  const gt = useGT();
  const blocks = parseNoteBlocks(text);
  if (blocks.length === 0) {
    return (
      <div data-guide-note-sheet="">
        <p>{gt`Empty note`}</p>
      </div>
    );
  }
  return (
    <div data-guide-note-sheet="">
      {blocks.map((block) => {
        if (block.type === "heading") {
          if (block.level === 1) return <h3 key={block.key}>{block.text}</h3>;
          if (block.level === 2) return <h4 key={block.key}>{block.text}</h4>;
          return <h5 key={block.key}>{block.text}</h5>;
        }
        if (block.type === "code") {
          return (
            <pre key={block.key}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.type === "quote") {
          return <blockquote key={block.key}>{block.text}</blockquote>;
        }
        if (block.type === "list") {
          if (block.ordered) {
            return (
              <ol key={block.key}>
                {block.items.map((item) => (
                  <li key={item.key}>{item.text}</li>
                ))}
              </ol>
            );
          }
          const isChecklist = block.items.some((item) => item.checked !== null);
          return (
            <ul key={block.key} data-guide-checklist={isChecklist ? "" : undefined}>
              {block.items.map((item) => (
                <li key={item.key}>
                  {item.checked !== null ? (
                    <>
                      <span aria-hidden="true">{item.checked ? "☑ " : "☐ "}</span>
                      <span>{item.text}</span>
                    </>
                  ) : (
                    item.text
                  )}
                </li>
              ))}
            </ul>
          );
        }
        return <p key={block.key}>{block.text}</p>;
      })}
    </div>
  );
}

export function GuideThumb({ artifact }: { readonly artifact: GuideArtifact }) {
  const { ref } = useToolGuide();
  return <ArtifactThumbnail source={ref} artifact={artifact} />;
}

export function ArtifactThumbnail({
  source: ref,
  artifact,
}: {
  source: ScopedThreadRef;
  artifact: GuideArtifact;
}) {
  const gt = useGT();
  const { ref: lazyRef, visible } = useLazyVisible();
  const content = useGuideArtifactContent(ref, artifact, visible);
  const { ref: frameWrapRef, scale } = useScaledThumbTransform(
    visible && artifact.kind === "preview" && content.status === "ready" && content.text !== null,
  );
  const [imageFailedSrc, setImageFailedSrc] = useState<string | null>(null);

  const noteLines =
    artifact.kind === "note" && content.text !== null ? noteThumbnailLines(content.text) : [];

  let body: ReactNode;
  if (content.status === "error") {
    body = (
      <span data-guide-thumb-fallback="" aria-hidden="true">
        {artifact.kind === "image" ? <ImageOff size={14} /> : <FileText size={14} />}
      </span>
    );
  } else if (isArtifactImage(artifact) && content.status === "ready" && content.objectUrl) {
    body =
      imageFailedSrc === content.objectUrl ? (
        <span data-guide-thumb-fallback="" aria-hidden="true">
          <ImageOff size={14} />
        </span>
      ) : (
        <img
          data-guide-thumb-img=""
          src={content.objectUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImageFailedSrc(content.objectUrl)}
        />
      );
  } else if (
    visible &&
    artifact.kind === "preview" &&
    content.status === "ready" &&
    content.text !== null
  ) {
    body = (
      <span ref={frameWrapRef} data-guide-thumb-frame-wrap="" aria-hidden="true">
        <SafeHtmlFrame
          html={content.text}
          label={gt`Thumbnail preview of ${{ name: artifact.title }}`}
          thumbnail
          scale={scale}
        />
      </span>
    );
  } else if (artifact.kind === "note" && content.status === "ready") {
    body = (
      <span data-guide-thumb-note="" aria-hidden="true">
        {noteLines.length > 0 ? (
          (() => {
            const seen = new Map<string, number>();
            return noteLines.map((line) => {
              const count = (seen.get(line) ?? 0) + 1;
              seen.set(line, count);
              return <span key={`${line}:${count}`}>{line}</span>;
            });
          })()
        ) : (
          <span>{artifact.title}</span>
        )}
      </span>
    );
  } else {
    body = (
      <span data-guide-thumb-fallback="" aria-hidden="true">
        {artifact.kind === "image" ? (
          <FileImage size={14} />
        ) : artifact.kind === "preview" ? (
          <Eye size={14} />
        ) : (
          <FileText size={14} />
        )}
      </span>
    );
  }

  return (
    <span ref={lazyRef} data-guide-thumb="">
      {body}
    </span>
  );
}

export function GuideArtifactIndex() {
  const gt = useGT();
  const { ref, artifacts, artifact, selectArtifact, showDetail, machine, repo } = useToolGuide();
  const kindLabel = useKindLabels();
  const formatLabel = useFormatLabel();
  const threadKey = `${ref.environmentId}:${ref.threadId}`;
  const [filterState, setFilterState] = useState<{
    readonly threadKey: string;
    readonly filter: GuideArtifactFilter;
  }>({ threadKey, filter: "all" });
  const filter = filterState.threadKey === threadKey ? filterState.filter : "all";
  const setFilter = (next: GuideArtifactFilter) => setFilterState({ threadKey, filter: next });

  const groups = groupArtifacts(artifacts);
  const counts = countArtifactGroups(groups);
  const visibleGroups = filterArtifactGroups(groups, filter);

  const filterItems: readonly {
    readonly key: GuideArtifactFilter;
    readonly label: string;
    readonly count: number;
  }[] = [
    { key: "all", label: gt`All`, count: counts.all },
    { key: "website", label: gt`Websites`, count: counts.website },
    { key: "image", label: gt`Images`, count: counts.image },
    { key: "document", label: gt`Documents`, count: counts.document },
    { key: "note", label: gt`Notes`, count: counts.note },
  ];

  const subtitle =
    groups.length === 0
      ? gt`None saved in this thread`
      : groups.length === 1
        ? gt`1 saved in this thread`
        : gt`${{ count: groups.length }} saved in this thread`;

  return (
    <div data-guide-artifacts="" data-guide-artifacts-index="">
      <div className="ax-h">
        <h2>{gt`Artifacts`}</h2>
        <span className="ax-hsub">{subtitle}</span>
        <span className="ax-grow" />
      </div>

      <div className="ax-filt" role="group" aria-label={gt`Filter artifacts`}>
        {filterItems.map((entry) => {
          const active = filter === entry.key;
          return (
            <button
              key={entry.key}
              type="button"
              className={active ? "ax-fon" : undefined}
              aria-pressed={active}
              onClick={() => setFilter(entry.key)}
            >
              {entry.label}
              <em>{entry.count}</em>
            </button>
          );
        })}
      </div>

      <div className="ax-arts">
        {visibleGroups.length === 0 ? (
          <div className="ax-empty-box">
            <div className="ax-empty-row">
              <GullsEngraving />
              <span>
                {groups.length === 0
                  ? gt`No artifacts saved in this thread yet.`
                  : gt`No artifacts match this filter.`}
              </span>
            </div>
            {groups.length > 0 && filter !== "all" ? (
              <button type="button" className="ax-empty-reset" onClick={() => setFilter("all")}>
                {gt`Show all`}
              </button>
            ) : null}
          </div>
        ) : (
          visibleGroups.map((group) => {
            const isSelectedGroup = artifact?.group === group.group;
            const latest = group.latest;
            const activeVersion =
              isSelectedGroup && artifact && group.versions.some((item) => item.id === artifact.id)
                ? artifact
                : latest;
            const isLatestActive = activeVersion.id === latest.id;

            if (isSelectedGroup) {
              return (
                <div key={group.group} className="ax-art ax-sel ax-big">
                  <button
                    type="button"
                    className="ax-big-head"
                    onClick={() => {
                      selectArtifact(activeVersion.id);
                      showDetail();
                    }}
                  >
                    <span className="ax-thumb ax-tbig">
                      <GuideThumb artifact={activeVersion} />
                    </span>
                    <span className="ax-artc">
                      <span className="ax-kind">{kindLabel(activeVersion)}</span>
                      <b className="ax-artt">{activeVersion.title}</b>
                      <span className="ax-actsub">
                        <AuthorMark author={activeVersion.author} size={12} />
                        {gt`Saved by ${{ author: activeVersion.author }}`}
                      </span>
                      <span className="ax-vtag">
                        {isLatestActive
                          ? gt`${{ name: savedName(activeVersion, gt) }} · current`
                          : gt`${{ name: savedName(activeVersion, gt) }} · older`}
                      </span>
                    </span>
                    <span className="ax-pull" aria-hidden="true">
                      <ChevronRight size={15} />
                    </span>
                  </button>

                  <div className="ax-vers">
                    {group.versions.map((ver) => {
                      const isCurrentSelected = ver.id === activeVersion.id;
                      const isNewest = ver.id === latest.id;
                      const summary = isNewest
                        ? ver.bytes !== null
                          ? gt`Current · ${{ size: formatBytes(ver.bytes) }}`
                          : gt`Current`
                        : ver.title !== latest.title
                          ? ver.title
                          : ver.bytes !== null
                            ? formatBytes(ver.bytes)
                            : formatLabel(ver.mime, ver.kind);
                      return (
                        <button
                          key={ver.id}
                          type="button"
                          className={isCurrentSelected ? "ax-ver ax-von" : "ax-ver"}
                          aria-current={isCurrentSelected ? "true" : undefined}
                          onClick={() => {
                            selectArtifact(ver.id);
                            showDetail();
                          }}
                        >
                          <span className="ax-vdot" aria-hidden="true" />
                          <b>v{ver.version}</b>
                          <span className="ax-ell">{summary}</span>
                          <span className="ax-grow" />
                          <span className="ax-time">{formatShortTime(ver.at)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            }

            const kindSummary =
              latest.bytes !== null
                ? gt`${{ kind: kindLabel(latest) }} · ${{ size: formatBytes(latest.bytes) }}`
                : gt`${{ kind: kindLabel(latest) }} · ${{ format: formatLabel(latest.mime, latest.kind) }}`;

            return (
              <button
                key={group.group}
                type="button"
                className="ax-art"
                onClick={() => {
                  selectArtifact(latest.id);
                  showDetail();
                }}
              >
                <span className="ax-thumb">
                  <GuideThumb artifact={latest} />
                </span>
                <span className="ax-artc">
                  <b className="ax-ell">{latest.title}</b>
                  <span className="ax-artk">
                    {latest.kind === "image" ? (
                      <FileImage size={12} aria-hidden="true" />
                    ) : latest.kind === "note" ? (
                      <FileText size={12} aria-hidden="true" />
                    ) : (
                      <Eye size={12} aria-hidden="true" />
                    )}
                    {kindSummary}
                  </span>
                  <span className="ax-actsub">
                    {group.versions.length > 1
                      ? latest.previewId === null
                        ? gt`${{ count: group.versions.length }} revisions · ${{ author: latest.author }}`
                        : gt`${{ count: group.versions.length }} versions · ${{ author: latest.author }}`
                      : gt`Saved by ${{ author: latest.author }}`}
                  </span>
                </span>
                <span className="ax-time ax-r">{formatShortTime(latest.at)}</span>
              </button>
            );
          })
        )}
      </div>

      <div className="ax-colophon">
        <GullsEngraving />
        <span>
          {repo
            ? gt`Artifacts stay with this thread on ${{ machine }}. Nothing here is pushed to ${{ repo }}.`
            : gt`Artifacts stay with this thread on ${{ machine }}.`}
        </span>
      </div>
    </div>
  );
}

function ArtifactBodyView({
  artifact,
  content,
  viewMode,
  onRetry,
  onImageLoad,
  onImageError,
  imageFailed,
}: {
  readonly artifact: GuideArtifact;
  readonly content: LoadedArtifactContent;
  readonly viewMode: "preview" | "source";
  readonly onRetry: () => void;
  readonly onImageLoad: (src: string, width: number, height: number) => void;
  readonly onImageError: (src: string) => void;
  readonly imageFailed: boolean;
}) {
  const gt = useGT();

  if (artifact.mime === "application/pdf") {
    return (
      <div data-guide-card-state="">
        <FileText size={24} aria-hidden="true" />
        <span>{gt`Download this PDF to read it on your device.`}</span>
      </div>
    );
  }
  if (content.status === "loading" || content.status === "idle") {
    return (
      <div data-guide-card-state="">
        <progress aria-label={gt`Loading artifact preview`} />
        <span>{gt`Loading preview…`}</span>
      </div>
    );
  }
  if (content.status === "error") {
    return (
      <div data-guide-card-state="" role="alert">
        <AlertCircle size={18} aria-hidden="true" />
        <span>{content.error ?? gt`Could not load this artifact.`}</span>
        <button type="button" className="ap-btn ap-quiet ap-sm" onClick={onRetry}>
          <RotateCw size={14} aria-hidden="true" />
          {gt`Retry`}
        </button>
      </div>
    );
  }
  if (artifact.kind === "preview" && !isArtifactImage(artifact)) {
    const html = content.text ?? "";
    if (viewMode === "source") {
      return (
        <pre data-guide-source-code="">
          <code>{html}</code>
        </pre>
      );
    }
    return <SafeHtmlFrame html={html} label={gt`Preview of ${{ name: artifact.title }}`} />;
  }
  if (isArtifactImage(artifact)) {
    if (!content.objectUrl || imageFailed) {
      return (
        <div data-guide-card-state="" role="alert">
          <ImageOff size={18} aria-hidden="true" />
          <span>{gt`This image could not be displayed.`}</span>
        </div>
      );
    }
    const src = content.objectUrl;
    return (
      <img
        data-guide-preview-image=""
        src={src}
        alt={artifact.title}
        loading="lazy"
        decoding="async"
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            onImageLoad(src, img.naturalWidth, img.naturalHeight);
          }
        }}
        onError={() => onImageError(src)}
      />
    );
  }
  return <SafeNoteContent text={content.text ?? ""} />;
}

async function copyArtifact(artifact: GuideArtifact, blob: Blob, gt: ReturnType<typeof useGT>) {
  if (isArtifactImage(artifact) && !isSvgArtifact(artifact, blob.type)) {
    const mime = normalizeMime(blob.type) || normalizeMime(artifact.mime);
    if (
      typeof ClipboardItem === "undefined" ||
      typeof navigator === "undefined" ||
      typeof navigator.clipboard?.write !== "function" ||
      (typeof ClipboardItem.supports === "function" && !ClipboardItem.supports(mime))
    ) {
      throw new Error(gt`Copying this image format isn't supported here. Use Download instead.`);
    }
    await navigator.clipboard.write([new ClipboardItem({ [mime]: blob })]);
    return;
  }
  const text = await blob.text();
  if (!(await writeTextToClipboard(text, namedClipboardTarget(artifact.title)))) {
    throw new Error(gt`There is no text to copy.`);
  }
}

export function GuideArtifacts() {
  const gt = useGT();
  const m = useMessages();
  const {
    ref,
    thread,
    project,
    artifacts,
    artifact,
    activities,
    selectArtifact,
    restoreArtifact,
    selectActivity,
    createDraft,
    openChat,
  } = useToolGuide();
  const kindLabel = useKindLabels();
  const formatLabel = useFormatLabel();
  const dialogTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const threadKey = `${ref.environmentId}:${ref.threadId}`;
  const scopeKey = `${threadKey}:${artifact?.id ?? ""}`;

  const [retryState, setRetryState] = useState<{ readonly scopeKey: string; readonly n: number }>({
    scopeKey,
    n: 0,
  });
  const retryToken = retryState.scopeKey === scopeKey ? retryState.n : 0;

  const [otherRetryState, setOtherRetryState] = useState<{
    readonly key: string;
    readonly n: number;
  }>({ key: "", n: 0 });

  const [compareState, setCompareState] = useState<{
    readonly scopeKey: string;
    readonly compareId: string;
  } | null>(null);
  const activeCompareId = compareState?.scopeKey === scopeKey ? compareState.compareId : null;

  const [viewModeState, setViewModeState] = useState<{
    readonly scopeKey: string;
    readonly mode: "preview" | "source";
  } | null>(null);
  const viewMode = viewModeState?.scopeKey === scopeKey ? viewModeState.mode : "preview";

  const [expandedScope, setExpandedScope] = useState<string | null>(null);
  const expanded = artifact !== null && expandedScope === scopeKey;

  const [busyAction, setBusyAction] = useState<"download" | "copy" | null>(null);
  const [copiedScope, setCopiedScope] = useState<string | null>(null);
  const copied = copiedScope === scopeKey;

  const [actionErrorState, setActionErrorState] = useState<{
    readonly scopeKey: string;
    readonly message: string;
  } | null>(null);
  const actionError = actionErrorState?.scopeKey === scopeKey ? actionErrorState.message : null;

  const [imageMetaState, setImageMetaState] = useState<{
    readonly src: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);

  const groups = groupArtifacts(artifacts);
  const activeGroup = artifact
    ? (groups.find((entry) => entry.group === artifact.group) ?? null)
    : null;
  const versions = activeGroup?.versions ?? (artifact ? [artifact] : []);
  const latestVersion = activeGroup?.latest ?? artifact;
  const previousVersion = artifact ? findPreviousVersion(versions, artifact) : null;
  const compareTarget = activeCompareId
    ? (versions.find((entry) => entry.id === activeCompareId) ?? null)
    : null;
  const diffTarget = compareTarget ?? previousVersion;
  const otherRetryKey = `${scopeKey}:${diffTarget?.id ?? ""}`;
  const otherRetryToken = otherRetryState.key === otherRetryKey ? otherRetryState.n : 0;

  const activeContent = useGuideArtifactContent(ref, artifact, artifact !== null, retryToken);
  const diffContent = useGuideArtifactContent(
    ref,
    diffTarget,
    diffTarget !== null,
    otherRetryToken,
  );

  const sourceActivity: GuideActivity | null = artifact
    ? findSourceActivity(activities, artifact)
    : null;

  const computedDiff =
    !artifact ||
    !diffTarget ||
    artifact.kind === "image" ||
    diffTarget.kind === "image" ||
    activeContent.status !== "ready" ||
    diffContent.status !== "ready" ||
    activeContent.text === null ||
    diffContent.text === null
      ? null
      : computeLineDiff(diffContent.text, activeContent.text);

  const diffSummary = computedDiff ? summarizeDiff(computedDiff) : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear the temporary Copied button label timer on unmount.
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the native modal dialog open state with React state so showModal handles focus trapping, inert page, and Escape return focus.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (expanded && !dialog.open) {
      dialog.showModal();
      closeButtonRef.current?.focus();
    } else if (!expanded && dialog.open) {
      dialog.close();
    }
  }, [expanded]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polyfill click-outside light dismiss only on browsers lacking native dialog closedBy support.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  if (!artifact) {
    return (
      <div data-guide-artifacts="" data-guide-artifacts-pane="">
        <div className="ap-stage4">
          <div className="ap-mount">
            <div className="ap-empty-stage">
              <GullsEngraving />
              <h3>{artifacts.length === 0 ? gt`No artifacts yet` : gt`Select an artifact`}</h3>
              <p>
                {artifacts.length === 0
                  ? gt`Saved HTML previews, images, and notes from this thread appear here.`
                  : gt`Choose an artifact from the index to inspect its preview, history, and source.`}
              </p>
              {artifacts.length === 0 ? (
                <button
                  type="button"
                  className="ap-btn ap-quiet ap-sm"
                  onClick={() => openChat(thread?.thread.id)}
                >
                  <MessageSquareText size={14} aria-hidden="true" />
                  {gt`Open chat`}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const handleDownload = async () => {
    setBusyAction("download");
    setActionErrorState(null);
    try {
      const blob = await readGuideArtifact(ref, artifact);
      // Blob downloads keep desktop's custom app scheme from navigating to an external browser.
      const downloadUrl = URL.createObjectURL(blob);
      // Schedule revocation before click so the URL is cleaned up even if click throws.
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = artifactDownloadFilename(artifact, blob.type);
      anchor.click();
    } catch (cause) {
      const message = thrownErrorMessage(cause, m) ?? gt`Could not download this artifact.`;
      setActionErrorState({ scopeKey, message });
      toastManager.add({
        type: "error",
        title: gt`Could not download artifact`,
        description: message,
      });
    }
    setBusyAction(null);
  };

  const handleCopy = async () => {
    setBusyAction("copy");
    setActionErrorState(null);
    try {
      const blob = await readGuideArtifact(ref, artifact);
      await copyArtifact(artifact, blob, gt);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopiedScope(scopeKey);
      copyTimerRef.current = setTimeout(() => setCopiedScope(null), 2000);
    } catch (cause) {
      const message = thrownErrorMessage(cause, m) ?? gt`Could not copy this artifact.`;
      setActionErrorState({ scopeKey, message });
      toastManager.add({
        type: "error",
        title: gt`Could not copy artifact`,
        description: message,
      });
    }
    setBusyAction(null);
  };

  const isSvg = isSvgArtifact(artifact, activeContent.mime);
  const copyLabel = copied
    ? gt`Copied`
    : artifact.kind === "preview" && !isArtifactImage(artifact)
      ? gt`Copy HTML`
      : artifact.kind === "note"
        ? libraryKind(artifact) === "document"
          ? gt`Copy text`
          : gt`Copy note`
        : isSvg
          ? gt`Copy SVG`
          : gt`Copy image`;

  const expandLabel =
    artifact.kind === "preview"
      ? gt`Open preview`
      : artifact.kind === "image"
        ? gt`Open image`
        : libraryKind(artifact) === "document"
          ? gt`Open document`
          : gt`Open note`;

  const activeBytes = activeContent.bytes ?? artifact.bytes;
  const savedTime = formatShortTime(artifact.at);
  const imageMeta =
    isArtifactImage(artifact) &&
    activeContent.objectUrl &&
    imageMetaState?.src === activeContent.objectUrl
      ? imageMetaState
      : null;

  const byteDelta =
    diffTarget && activeBytes !== null && (diffContent.bytes ?? diffTarget.bytes) !== null
      ? activeBytes - (diffContent.bytes ?? diffTarget.bytes ?? 0)
      : null;

  return (
    <div data-guide-artifacts="" data-guide-artifacts-pane="">
      <section className="ap-hd4">
        <div>
          <h2>{artifact.title}</h2>
          <p>
            {versions.length > 1 ? (
              <span className="ap-ver-wrap">
                <select
                  className="ap-ver-select"
                  aria-label={artifact.previewId === null ? gt`Revision` : gt`Version`}
                  value={artifact.id}
                  onChange={(event) => selectArtifact(event.target.value)}
                >
                  {versions.map((ver) => (
                    <option key={ver.id} value={ver.id}>
                      {savedName(ver, gt)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} className="ap-ver-chevron" aria-hidden="true" />
              </span>
            ) : (
              <span className="ap-ver">{savedName(artifact, gt)}</span>
            )}
            <span>{kindLabel(artifact)}</span>
            <span className="ap-sep" aria-hidden="true" />
            <AuthorMark author={artifact.author} size={13} />
            <span>
              {savedTime
                ? gt`Saved by ${{ author: artifact.author }} at ${{ time: savedTime }}`
                : gt`Saved by ${{ author: artifact.author }}`}
            </span>
          </p>
        </div>
        <span className="ap-grow" />
        <button
          type="button"
          className="ap-btn ap-quiet"
          disabled={busyAction === "download"}
          onClick={() => void handleDownload()}
        >
          <Download size={15} aria-hidden="true" />
          {gt`Download`}
        </button>
        {artifact.mime !== "application/pdf" ? (
          <button
            type="button"
            className="ap-btn ap-primary"
            onClick={() => setExpandedScope(scopeKey)}
          >
            <Maximize2 size={15} aria-hidden="true" />
            {expandLabel}
          </button>
        ) : null}
      </section>

      {actionError ? (
        <p data-guide-inline-error="" role="alert">
          {actionError}
        </p>
      ) : null}

      <div className="ap-stage4">
        <div className="ap-mount">
          {compareTarget ? (
            <div data-guide-compare="">
              <div data-guide-compare-bar="">
                <b>
                  {gt`Comparing ${{ older: savedName(compareTarget, gt) }} and ${{ current: savedName(artifact, gt) }}`}
                </b>
                <button
                  type="button"
                  className="ap-btn ap-quiet ap-sm"
                  onClick={() => setCompareState(null)}
                >
                  <X size={14} aria-hidden="true" />
                  {gt`Close compare`}
                </button>
              </div>

              <div data-guide-compare-grid="">
                <section data-guide-compare-pane="">
                  <header>
                    <b>{savedName(compareTarget, gt)}</b>
                    <span>{formatShortTime(compareTarget.at)}</span>
                  </header>
                  <ArtifactBodyView
                    artifact={compareTarget}
                    content={diffContent}
                    viewMode={viewMode}
                    onRetry={() =>
                      setOtherRetryState((prev) => ({
                        key: otherRetryKey,
                        n: prev.key === otherRetryKey ? prev.n + 1 : 1,
                      }))
                    }
                    onImageLoad={(src, width, height) => setImageMetaState({ src, width, height })}
                    onImageError={setFailedImageSrc}
                    imageFailed={failedImageSrc === diffContent.objectUrl}
                  />
                </section>

                <section data-guide-compare-pane="">
                  <header>
                    <b>{savedName(artifact, gt)}</b>
                    <span>{savedTime}</span>
                  </header>
                  <ArtifactBodyView
                    artifact={artifact}
                    content={activeContent}
                    viewMode={viewMode}
                    onRetry={() =>
                      setRetryState((prev) => ({
                        scopeKey,
                        n: prev.scopeKey === scopeKey ? prev.n + 1 : 1,
                      }))
                    }
                    onImageLoad={(src, width, height) => setImageMetaState({ src, width, height })}
                    onImageError={setFailedImageSrc}
                    imageFailed={failedImageSrc === activeContent.objectUrl}
                  />
                </section>
              </div>

              {computedDiff ? (
                <div data-guide-diff-table="" role="region" aria-label={gt`Line differences`}>
                  {computedDiff.lines.map((line) => (
                    <div
                      key={`${line.kind}:${line.oldLine ?? ""}:${line.newLine ?? ""}`}
                      data-guide-diff-row={line.kind}
                    >
                      <span>{line.oldLine ?? ""}</span>
                      <span>{line.newLine ?? ""}</span>
                      <span aria-hidden="true">
                        {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
                      </span>
                      <span>{line.text}</span>
                    </div>
                  ))}
                  {computedDiff.truncated ? (
                    <div data-guide-diff-row="same">
                      <span />
                      <span />
                      <span />
                      <span>{gt`Large file shown as a single changed block.`}</span>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <article className="ap-card">
              <span className="ap-corner ap-c1" aria-hidden="true" />
              <span className="ap-corner ap-c2" aria-hidden="true" />
              <span className="ap-corner ap-c3" aria-hidden="true" />
              <span className="ap-corner ap-c4" aria-hidden="true" />

              <div data-guide-card-media={isArtifactImage(artifact) ? "image" : artifact.kind}>
                <ArtifactBodyView
                  artifact={artifact}
                  content={activeContent}
                  viewMode={viewMode}
                  onRetry={() =>
                    setRetryState((prev) => ({
                      scopeKey,
                      n: prev.scopeKey === scopeKey ? prev.n + 1 : 1,
                    }))
                  }
                  onImageLoad={(src, width, height) => setImageMetaState({ src, width, height })}
                  onImageError={setFailedImageSrc}
                  imageFailed={failedImageSrc === activeContent.objectUrl}
                />
              </div>

              <div className="ap-cbody">
                <div data-guide-card-head="">
                  <span className="ap-ckick">
                    {project
                      ? gt`${{ project }} · ${{ kind: kindLabel(artifact) }}`
                      : kindLabel(artifact)}
                  </span>
                  {artifact.kind === "preview" && activeContent.text !== null ? (
                    <div data-guide-view-toggle="" role="group" aria-label={gt`Preview mode`}>
                      <button
                        type="button"
                        aria-pressed={viewMode === "preview"}
                        onClick={() => setViewModeState({ scopeKey, mode: "preview" })}
                      >
                        <Eye size={12} aria-hidden="true" /> {gt`Preview`}
                      </button>
                      <button
                        type="button"
                        aria-pressed={viewMode === "source"}
                        onClick={() => setViewModeState({ scopeKey, mode: "source" })}
                      >
                        <Code2 size={12} aria-hidden="true" /> {gt`Source`}
                      </button>
                    </div>
                  ) : null}
                </div>
                <h3>{artifact.title}</h3>
                <div data-guide-card-meta="">
                  <span>
                    <b>{savedName(artifact, gt)}</b>{" "}
                    {formatLabel(activeContent.mime || artifact.mime, artifact.kind)}
                  </span>
                  {activeBytes !== null ? <span>{formatBytes(activeBytes)}</span> : null}
                  {imageMeta ? (
                    <span>
                      {gt`${{ width: imageMeta.width }} × ${{ height: imageMeta.height }} px`}
                    </span>
                  ) : null}
                  {savedTime ? <span>{savedTime}</span> : null}
                </div>
              </div>
            </article>
          )}
        </div>

        <aside className="ap-side4">
          <h4>
            {diffTarget ? gt`What changed in ${{ name: savedName(artifact, gt) }}` : gt`Details`}
          </h4>
          <ul className="ap-diff">
            {diffTarget ? (
              computedDiff ? (
                diffSummary.length > 0 ? (
                  (() => {
                    const seen = new Map<string, number>();
                    return diffSummary.map((item) => {
                      const baseKey = `${item.kind}:${item.text}`;
                      const count = (seen.get(baseKey) ?? 0) + 1;
                      seen.set(baseKey, count);
                      return (
                        <li key={`${baseKey}:${count}`}>
                          <span
                            className={
                              item.kind === "add"
                                ? "ap-plus"
                                : item.kind === "remove"
                                  ? "ap-minus"
                                  : "ap-eq"
                            }
                            aria-hidden="true"
                          >
                            {item.kind === "add" ? (
                              <Plus size={12} strokeWidth={2.4} />
                            ) : item.kind === "remove" ? (
                              <Minus size={12} strokeWidth={2.4} />
                            ) : (
                              <Equal size={12} strokeWidth={2.4} />
                            )}
                          </span>
                          <span>{item.text}</span>
                        </li>
                      );
                    });
                  })()
                ) : (
                  <li>
                    <span className="ap-eq" aria-hidden="true">
                      <Equal size={12} strokeWidth={2.4} />
                    </span>
                    <span>
                      {gt`No line differences from ${{ name: savedName(diffTarget, gt) }}`}
                    </span>
                  </li>
                )
              ) : diffContent.status === "loading" ? (
                <li>
                  <span className="ap-eq" aria-hidden="true">
                    <Equal size={12} strokeWidth={2.4} />
                  </span>
                  <span>{gt`Comparing with ${{ name: savedName(diffTarget, gt) }}…`}</span>
                </li>
              ) : (
                <>
                  <li>
                    <span className="ap-eq" aria-hidden="true">
                      <Equal size={12} strokeWidth={2.4} />
                    </span>
                    <span>{gt`Previous: ${{ name: savedName(diffTarget, gt) }}`}</span>
                  </li>
                  {byteDelta !== null ? (
                    <li>
                      <span className={byteDelta >= 0 ? "ap-plus" : "ap-minus"} aria-hidden="true">
                        {byteDelta >= 0 ? (
                          <Plus size={12} strokeWidth={2.4} />
                        ) : (
                          <Minus size={12} strokeWidth={2.4} />
                        )}
                      </span>
                      <span>
                        {byteDelta === 0
                          ? gt`Same file size`
                          : byteDelta > 0
                            ? gt`${{ delta: formatBytes(byteDelta) }} larger`
                            : gt`${{ delta: formatBytes(Math.abs(byteDelta)) }} smaller`}
                      </span>
                    </li>
                  ) : null}
                </>
              )
            ) : (
              <>
                <li>
                  <span className="ap-eq" aria-hidden="true">
                    <Equal size={12} strokeWidth={2.4} />
                  </span>
                  <span>{formatLabel(activeContent.mime || artifact.mime, artifact.kind)}</span>
                </li>
                {activeBytes !== null ? (
                  <li>
                    <span className="ap-eq" aria-hidden="true">
                      <Equal size={12} strokeWidth={2.4} />
                    </span>
                    <span>{formatBytes(activeBytes)}</span>
                  </li>
                ) : null}
                <li>
                  <span className="ap-eq" aria-hidden="true">
                    <Equal size={12} strokeWidth={2.4} />
                  </span>
                  <span>{gt`First one saved`}</span>
                </li>
              </>
            )}
          </ul>

          <h4>{artifact.previewId === null ? gt`Revisions` : gt`Versions`}</h4>
          {versions.map((ver) => {
            const isSelected = ver.id === artifact.id;
            const isLatest = latestVersion !== null && ver.id === latestVersion.id;
            const isComparing = activeCompareId === ver.id;
            const metaParts = [
              formatShortTime(ver.at),
              ver.bytes !== null ? formatBytes(ver.bytes) : "",
            ].filter(Boolean);
            return (
              <div key={ver.id} className={isSelected ? "ap-vrow ap-vcur" : "ap-vrow"}>
                <button
                  type="button"
                  className="ap-vrow-select"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => selectArtifact(ver.id)}
                >
                  <span className="ap-vn">{ver.version}</span>
                  <span>
                    <b>
                      {isSelected
                        ? isLatest
                          ? gt`Current`
                          : gt`Viewing`
                        : ver.title !== artifact.title
                          ? ver.title
                          : isLatest
                            ? gt`Latest`
                            : gt`Earlier`}
                    </b>
                    {metaParts.length > 0 ? <small>{metaParts.join(" · ")}</small> : null}
                  </span>
                </button>
                <span className="ap-vrow-actions">
                  {!isSelected ? (
                    <button
                      type="button"
                      className="ap-mini"
                      aria-pressed={isComparing}
                      onClick={() =>
                        setCompareState(isComparing ? null : { scopeKey, compareId: ver.id })
                      }
                    >
                      {isComparing ? gt`Comparing` : gt`Compare`}
                    </button>
                  ) : null}
                  {!isLatest ? (
                    <button type="button" className="ap-mini" onClick={() => restoreArtifact(ver)}>
                      {gt`Restore`}
                    </button>
                  ) : null}
                </span>
              </div>
            );
          })}

          <h4>{gt`Made from`}</h4>
          <div className="ap-org">
            <span>
              <MessageSquareText size={14} aria-hidden="true" />
            </span>
            <span>
              <b>{thread?.thread.title ?? gt`Source chat`}</b>
              <small>{gt`${{ author: artifact.author }} · chat`}</small>
            </span>
            <span className="ap-grow" />
            <button type="button" className="ap-mini" onClick={() => openChat(thread?.thread.id)}>
              {gt`Open`}
            </button>
          </div>

          {sourceActivity ? (
            <div className="ap-org">
              <span>
                <Wrench size={14} aria-hidden="true" />
              </span>
              <span>
                <b>{sourceActivity.title}</b>
                <small>
                  {[
                    sourceActivity.tool ?? sourceActivity.server ?? "",
                    formatShortTime(sourceActivity.at),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-mini"
                onClick={() => selectActivity(sourceActivity.id)}
              >
                {gt`Inspect`}
              </button>
            </div>
          ) : null}

          <div className="ap-side-acts">
            <button
              type="button"
              className="ap-btn ap-quiet ap-w"
              onClick={() =>
                createDraft(artifact.id, sourceActivity ? sourceActivity.id : undefined)
              }
            >
              <Send size={15} aria-hidden="true" />
              {gt`Hand off`}
            </button>
            {artifact.mime !== "application/pdf" ? (
              <button
                type="button"
                className="ap-btn ap-quiet ap-w"
                disabled={busyAction === "copy"}
                onClick={() => void handleCopy()}
              >
                {copied ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                {copyLabel}
              </button>
            ) : null}
          </div>
        </aside>
      </div>

      <dialog
        ref={(node) => {
          dialogRef.current = node;
          if (node) node.setAttribute("closedby", "any");
        }}
        data-guide-artifacts-dialog=""
        aria-labelledby={dialogTitleId}
        onClose={() => setExpandedScope(null)}
      >
        {expanded ? (
          <>
            <header>
              <h1 id={dialogTitleId}>{artifact.title}</h1>
              <span className="ap-ver">{savedName(artifact, gt)}</span>
              {artifact.kind === "preview" && activeContent.text !== null ? (
                <div data-guide-view-toggle="" role="group" aria-label={gt`Preview mode`}>
                  <button
                    type="button"
                    aria-pressed={viewMode === "preview"}
                    onClick={() => setViewModeState({ scopeKey, mode: "preview" })}
                  >
                    <Eye size={12} aria-hidden="true" /> {gt`Preview`}
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === "source"}
                    onClick={() => setViewModeState({ scopeKey, mode: "source" })}
                  >
                    <Code2 size={12} aria-hidden="true" /> {gt`Source`}
                  </button>
                </div>
              ) : null}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-quiet ap-sm"
                disabled={busyAction === "download"}
                onClick={() => void handleDownload()}
              >
                <Download size={14} aria-hidden="true" />
                {gt`Download`}
              </button>
              <button
                type="button"
                className="ap-btn ap-quiet ap-sm"
                disabled={busyAction === "copy"}
                onClick={() => void handleCopy()}
              >
                {copied ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copyLabel}
              </button>
              <button
                ref={closeButtonRef}
                type="button"
                className="ap-btn ap-primary ap-sm"
                autoFocus
                onClick={() => dialogRef.current?.close()}
              >
                <X size={14} aria-hidden="true" />
                {gt`Close`}
              </button>
            </header>
            <div data-guide-dialog-body={isArtifactImage(artifact) ? "image" : artifact.kind}>
              <ArtifactBodyView
                artifact={artifact}
                content={activeContent}
                viewMode={viewMode}
                onRetry={() =>
                  setRetryState((prev) => ({
                    scopeKey,
                    n: prev.scopeKey === scopeKey ? prev.n + 1 : 1,
                  }))
                }
                onImageLoad={(src, width, height) => setImageMetaState({ src, width, height })}
                onImageError={setFailedImageSrc}
                imageFailed={failedImageSrc === activeContent.objectUrl}
              />
            </div>
          </>
        ) : null}
      </dialog>
    </div>
  );
}
