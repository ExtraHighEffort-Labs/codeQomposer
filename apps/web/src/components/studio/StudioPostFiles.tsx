import type { ChatAttachment, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import { type ChatFileAttachment, isImageAttachment } from "~/types";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import { GuestMessageAttachments } from "../chat/GuestMessageAttachments";
import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

/** What was sent with a post. It opens here, since the room shows no single chat's files. */
export function StudioPostFiles({
  environmentId,
  attachments,
}: {
  readonly environmentId: EnvironmentId;
  readonly attachments: readonly ChatAttachment[];
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<ExpandedImagePreview | null>(null);
  const [file, setFile] = useState<ChatFileAttachment | null>(null);
  const images = attachments.filter(isImageAttachment);
  const urls = useAssetUrls(
    environmentId,
    images.map(({ id }) => ({ _tag: "attachment" as const, attachmentId: id })),
  );
  const urlOf = ({ id }: ChatAttachment) =>
    urls[images.findIndex((image) => image.id === id)] ?? undefined;
  return (
    <>
      <GuestMessageAttachments
        attachments={attachments}
        imageUrl={urlOf}
        onOpenImage={({ id }) =>
          setExpanded(
            buildExpandedImagePreview(
              images.map((image) => ({ ...image, previewUrl: urlOf(image) ?? "" })),
              id,
            ),
          )
        }
        onOpenFile={(opened) => {
          const video = buildAttachmentVideoPreview(environmentId, opened);
          if (video) setExpanded(video);
          else setFile(opened);
        }}
      />
      {expanded && <ExpandedImageDialog preview={expanded} onClose={() => setExpanded(null)} />}
      {file && (
        <Dialog open onOpenChange={(open) => !open && setFile(null)}>
          <DialogPopup
            className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
            showCloseButton={false}
          >
            <DialogTitle className="sr-only">{file.name}</DialogTitle>
            <AttachmentFilePreview
              name={file.name}
              mimeType={file.mimeType}
              sizeBytes={file.sizeBytes}
              asset={{ environmentId, attachmentId: file.id }}
              origin={gt`Team chat`}
              onClose={() => setFile(null)}
            />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
