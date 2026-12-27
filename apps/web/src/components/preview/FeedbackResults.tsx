import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleIcon,
  GitCompareArrowsIcon,
  MapPinPlusIcon,
  Undo2Icon,
} from "lucide-react";
import { useId } from "react";

import { Button } from "../ui/button";
import { designName } from "./designName";
import { type PinReview, pinCrop, pinReviews, toggleAccepted } from "./FeedbackResults.logic";
import type { FeedbackPin, FeedbackReceipt } from "./feedbackTypes";
import { pinStyle } from "./pinColors";
import { usePreviewVersionImage } from "./usePreviewVersions";
import "./FeedbackResults.css";

const CROP_BOX = { width: 58, height: 36 };

export function FeedbackResults({
  receipt,
  threadRef,
  version,
  before,
  response,
  numbered,
  onAccept,
  onViewBefore,
  onKeep,
  onCompare,
  onPin,
}: {
  receipt: FeedbackReceipt;
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  before: PreviewVersion | null;
  response: string;
  numbered: boolean;
  onAccept: (ids: readonly string[]) => void;
  onViewBefore: () => void;
  onKeep: () => void;
  onCompare: () => void;
  onPin: ((src: string) => void) | null;
}) {
  const gt = useGT();
  const titleId = useId();
  const image = usePreviewVersionImage(threadRef, version.id);
  const reviews = pinReviews(receipt, response, numbered);
  const approved = reviews.filter((review) => review.state === "approved").length;
  const open = approved < reviews.length;
  if (reviews.length === 0) return null;
  return (
    <section aria-labelledby={titleId} data-feedback-results="">
      <header data-feedback-results="head">
        <h3 id={titleId} data-feedback-results="title">
          {receipt.design
            ? receipt.design.number === null
              ? gt`Feedback on the design draft`
              : gt`Feedback on design ${{ name: designName(gt, receipt.design) }}`
            : receipt.versionNumber === null
              ? gt`Your pinned feedback`
              : gt`Feedback on V${{ number: receipt.versionNumber }}`}
        </h3>
        <p data-feedback-results="count" data-done={open ? undefined : ""}>
          {open ? (
            gt`${{ approved }} of ${{ count: reviews.length }} approved`
          ) : (
            <>
              <CheckIcon aria-hidden="true" />
              {gt`All approved`}
            </>
          )}
        </p>
      </header>
      <ol data-feedback-results="list">
        {reviews.map((review, index) => (
          <PinRow
            key={review.id}
            review={review}
            pin={receipt.pins[index]!}
            src={image.src}
            // Pins on a design have no place on the app's picture.
            version={receipt.design ? null : version}
            onToggle={() => onAccept(toggleAccepted(receipt, review.id))}
          />
        ))}
      </ol>
      {before || (open && onPin) ? (
        <div data-feedback-results="actions">
          {before ? (
            <>
              <Button size="sm" onClick={onKeep}>
                <CheckIcon aria-hidden="true" />
                {gt`Keep V${{ number: version.version }}`}
              </Button>
              <Button size="sm" variant="outline" onClick={onViewBefore}>
                <Undo2Icon aria-hidden="true" />
                {gt`View V${{ number: before.version }}`}
              </Button>
              <Button size="sm" variant="outline" onClick={onCompare}>
                <GitCompareArrowsIcon aria-hidden="true" />
                {gt`Compare changes`}
              </Button>
            </>
          ) : null}
          {open && onPin ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!image.src}
              onClick={() => image.src && onPin(image.src)}
            >
              <MapPinPlusIcon aria-hidden="true" />
              {gt({ context: "pin more feedback on the preview" })`Pin again`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PinRow({
  review,
  pin,
  src,
  version,
  onToggle,
}: {
  review: PinReview;
  pin: FeedbackPin;
  src: string | null;
  version: PreviewVersion | null;
  onToggle: () => void;
}) {
  const gt = useGT();
  const title = review.title ?? gt`Pin ${{ number: review.number }}`;
  const approved = review.state === "approved";
  return (
    <li data-feedback-results="pin" data-state={review.state} style={pinStyle(review.number)}>
      <span data-feedback-results="badge" aria-hidden="true">
        {review.number}
      </span>
      {version ? <PinCrop pin={pin} src={src} version={version} /> : null}
      <div data-feedback-results="body">
        <p data-feedback-results="name">{title}</p>
        {review.reply ? (
          <p data-feedback-results="line">{review.reply}</p>
        ) : (
          <>
            <p data-feedback-results="line">
              {review.request
                ? gt`You asked: “${{ request: review.request }}”`
                : gt`No comment on this pin`}
            </p>
            {approved ? null : (
              <p data-feedback-results="hint">
                {gt`The reply doesn’t mention this pin. Check it in the preview.`}
              </p>
            )}
          </>
        )}
      </div>
      <button
        type="button"
        data-feedback-results="toggle"
        aria-pressed={approved}
        aria-label={gt`Approve ${{ pin: title }}`}
        onClick={onToggle}
      >
        {approved ? <CheckIcon aria-hidden="true" /> : <CircleIcon aria-hidden="true" />}
      </button>
    </li>
  );
}

function PinCrop({
  pin,
  src,
  version,
}: {
  pin: FeedbackPin;
  src: string | null;
  version: PreviewVersion;
}) {
  const crop = pinCrop(pin, version, CROP_BOX);
  const dotX = (pin.x - crop.x) / crop.width;
  const dotY = (pin.y - crop.y) / crop.height;
  const dot = dotX >= 0 && dotX <= 1 && dotY >= 0 && dotY <= 1;
  return (
    <span data-feedback-results="crop" aria-hidden="true">
      {src ? (
        <img
          src={src}
          alt=""
          decoding="async"
          style={{
            width: `${100 / crop.width}%`,
            height: `${100 / crop.height}%`,
            left: `${(-crop.x / crop.width) * 100}%`,
            top: `${(-crop.y / crop.height) * 100}%`,
          }}
        />
      ) : null}
      {src && dot ? (
        <i data-feedback-results="dot" style={{ left: `${dotX * 100}%`, top: `${dotY * 100}%` }} />
      ) : null}
    </span>
  );
}
