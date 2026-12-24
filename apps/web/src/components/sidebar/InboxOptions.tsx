import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Check, ImageOff } from "lucide-react";
import { useId, useState } from "react";
import { useAssetUrlState } from "../../assets/assetUrls";
import { useQuestionOptionPreview } from "../chat/QuestionOptionPreview";
import { resolveProtocolRelativeMediaUrl } from "../media/mediaContent";
import { optionLabel, optionPicture, pictureFit, type OptionPicture } from "./InboxQuestion.logic";

function Picture({
  picture: { alt, source },
  thread: { environmentId, threadId },
}: {
  picture: OptionPicture;
  thread: ScopedThreadRef;
}) {
  const gt = useGT();
  const [fit, setFit] = useState<ReturnType<typeof pictureFit> | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const asset = useAssetUrlState(
    environmentId,
    source._tag === "Direct"
      ? null
      : {
          _tag: "media-file",
          threadId,
          path: source.path,
          ...(source.relative ? { hostOnly: true as const } : {}),
        },
  );
  const url =
    source._tag === "Direct"
      ? resolveProtocolRelativeMediaUrl(source.uri)
      : asset._tag === "Success"
        ? asset.url
        : null;
  return (
    <div className="fi-ask-picture" data-fit={fit}>
      {(source._tag !== "Direct" && asset._tag === "Failure") || (url && url === broken) ? (
        <span>
          <ImageOff size={18} aria-hidden />
          {gt`Image unavailable`}
        </span>
      ) : (
        url && (
          <img
            src={url}
            alt={alt}
            draggable={false}
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
              setFit(pictureFit(naturalWidth, naturalHeight))
            }
            onError={() => setBroken(url)}
          />
        )
      )}
    </div>
  );
}

export function InboxOptions({
  question,
  answer,
  threadRef,
  cwd,
  agent,
  disabled,
  onSelect,
}: {
  question: ThreadUserInputQuestion;
  answer: PendingUserInputDraftAnswer | undefined;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  agent: string;
  disabled: boolean;
  onSelect: (value: string) => void;
}) {
  const gt = useGT();
  const name = useId();
  const preview = useQuestionOptionPreview({
    question,
    answer,
    threadRef,
    cwd,
    disabled,
    onSelect,
  });
  // One preview has nothing to be compared with, so it stays behind its button.
  const visual = question.options.filter((option) => option.preview?.trim()).length > 1;
  return (
    <>
      <div className="cq-ib-options" data-visual={visual}>
        {question.options.map((option) => {
          const value = option.value ?? option.label;
          const checked = isPendingUserInputOptionSelected(question, answer, value);
          const { text, suggested } = optionLabel(option.label);
          const picture = visual ? optionPicture(option.preview, cwd) : null;
          const description = option.description.trim();
          return (
            <div
              className="cq-ib-option"
              key={value}
              data-selected={checked}
              data-pictured={visual && !!option.preview?.trim()}
            >
              {picture ? (
                <Picture
                  picture={picture.alt === text ? { ...picture, alt: "" } : picture}
                  thread={threadRef}
                />
              ) : (
                visual && preview.thumbnail(option)
              )}
              <label>
                <span className="cq-ib-mark">
                  <input
                    type={question.multiSelect ? "checkbox" : "radio"}
                    name={name}
                    value={value}
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onSelect(value)}
                  />
                  {checked && <Check size={13} strokeWidth={3} aria-hidden />}
                </span>
                <span>
                  <strong dir="auto">{text}</strong>
                  {description && description !== option.label.trim() && (
                    <small dir="auto">{description}</small>
                  )}
                </span>
                {suggested && <em>{gt`${{ agent }}’s pick`}</em>}
              </label>
              {preview.zoom(option)}
            </div>
          );
        })}
      </div>
      {preview.dialog}
    </>
  );
}
