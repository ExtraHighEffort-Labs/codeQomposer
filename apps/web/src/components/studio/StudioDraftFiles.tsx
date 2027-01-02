import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useGT, useMessages } from "gt-react";
import { FileTextIcon, ImageIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { composerFileNeedsReattach } from "~/composerDraftStore";
import { useAttachmentUploadProgress } from "~/hooks/useAttachmentUploadProgress";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { attachmentUploadFailureText } from "~/lib/attachmentUploadState";
import { useAttachmentUploadStore } from "~/lib/attachmentUploads";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import type { PreparingComposerImage } from "../chat/preparingComposerImages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { StudioFile } from "./studioFiles";
import type { StudioFiles } from "./useStudioFiles";

/** The pictures and files that go with the message, each with its upload and a way to take it out. */
export function StudioDraftFiles({
  files,
  locked,
  onRemoved,
}: {
  readonly files: StudioFiles;
  /** The host is taking the message with these files. */
  readonly locked: boolean;
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<ExpandedImagePreview | null>(null);
  const { attached, preparing } = files;
  const images = attached.filter((file) => file.type === "image");
  const shared = {
    onRetry: files.retry,
    onRemove: (file: StudioFile | PreparingComposerImage) => {
      files.remove(file);
      onRemoved();
    },
  };
  if (attached.length + preparing.length === 0) return null;
  return (
    <>
      <ul
        role="list"
        aria-label={gt`Attachments`}
        inert={locked}
        className="flex max-h-36 min-w-0 flex-wrap items-end gap-2 overflow-x-hidden overflow-y-auto p-1"
      >
        {images.map((image) => (
          <ImageTile
            key={image.id}
            image={image}
            ready={image}
            onExpand={() => setExpanded(buildExpandedImagePreview(images, image.id))}
            {...shared}
          />
        ))}
        {/* Keyed by the ID the finished picture takes, so its thumbnail stays as it is. */}
        {preparing.map((image) => (
          <ImageTile key={image.id} image={image} ready={null} {...shared} />
        ))}
        {attached.map(
          (file) => file.type === "file" && <FileChip key={file.id} file={file} {...shared} />,
        )}
      </ul>
      {expanded && <ExpandedImageDialog preview={expanded} onClose={() => setExpanded(null)} />}
    </>
  );
}

interface TileActions {
  readonly onRetry: (file: StudioFile) => void;
  readonly onRemove: (file: StudioFile | PreparingComposerImage) => void;
}

function useUpload(id: string) {
  const m = useMessages();
  const upload = useAttachmentUploadStore((store) => store.uploadsByImageId[id]);
  const progress = useAttachmentUploadProgress(id, upload);
  return {
    progress,
    failure: upload?.status === "failed" ? attachmentUploadFailureText(upload, m) : null,
  };
}

function ImageTile({
  image,
  ready,
  onExpand,
  onRetry,
  onRemove,
}: TileActions & {
  readonly image: Extract<StudioFile, { type: "image" }> | PreparingComposerImage;
  /** Null while the picture is still being prepared. */
  readonly ready: StudioFile | null;
  readonly onExpand?: () => void;
}) {
  const gt = useGT();
  const { progress, failure } = useUpload(image.id);
  const state = ready
    ? progress
    : gt({ context: "attachment status while an image is being processed" })`Preparing`;
  return (
    <li className="relative size-16 shrink-0 overflow-hidden rounded-lg border border-(--pill-line)">
      <button
        type="button"
        disabled={!onExpand}
        aria-label={gt`Preview ${{ name: image.name }}`}
        onClick={onExpand}
        className="block size-full cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
      >
        <ComposerImageThumbnail
          file={image.file}
          alt=""
          className="size-full object-cover"
          fallback={
            <span className="grid size-full place-items-center text-muted-foreground">
              <ImageIcon aria-hidden className="size-4" />
            </span>
          }
        />
      </button>
      {state && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground">
          {state}
        </span>
      )}
      {ready && failure && (
        <span className="absolute start-0.5 bottom-0.5">
          <RetryUpload
            name={image.name}
            reason={failure}
            variant="overlay"
            onRetry={() => onRetry(ready)}
          />
        </span>
      )}
      <span className="absolute end-0.5 top-0.5">
        <Button
          size="icon-xs"
          variant="media-close"
          aria-label={gt`Remove ${{ name: image.name }}`}
          onClick={() => onRemove(image)}
        >
          <XIcon aria-hidden />
        </Button>
      </span>
    </li>
  );
}

function FileChip({
  file,
  onRetry,
  onRemove,
}: TileActions & { readonly file: Extract<StudioFile, { type: "file" }> }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { progress, failure } = useUpload(file.id);
  const missing = composerFileNeedsReattach(file);
  const failed = missing ? null : failure;
  let state: ReactNode = progress ?? formatAttachmentSize(file.sizeBytes, m, locale);
  if (missing) state = gt`Attach again`;
  else if (failed) state = <span className="text-destructive-foreground">{failed}</span>;
  return (
    <li className="flex min-w-0 max-w-full items-center">
      <Badge variant="chip" size="chip" title={file.name}>
        <FileTextIcon aria-hidden />
        <span dir="auto" className="min-w-0 max-w-48 truncate">
          {file.name}
        </span>
        <span className="min-w-0 max-w-40 truncate">{state}</span>
      </Badge>
      {failed && (
        <RetryUpload
          name={file.name}
          reason={failed}
          variant="ghost-muted"
          onRetry={() => onRetry(file)}
        />
      )}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Remove ${{ name: file.name }}`}
        onClick={() => onRemove(file)}
      >
        <XIcon aria-hidden />
      </Button>
    </li>
  );
}

function RetryUpload({
  name,
  reason,
  variant,
  onRetry,
}: {
  readonly name: string;
  readonly reason: string;
  readonly variant: "overlay" | "ghost-muted";
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={reason}
      render={
        <Button
          size="icon-xs"
          variant={variant}
          aria-label={gt`Retry upload for ${{ name }}`}
          onClick={onRetry}
        />
      }
    >
      <RefreshIcon />
    </SharedTooltipTrigger>
  );
}
