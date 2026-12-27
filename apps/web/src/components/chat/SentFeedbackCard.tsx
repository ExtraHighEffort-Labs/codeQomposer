import { ChevronDownIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";
import { AttachmentImage } from "../media/AttachmentImage";
import { designName } from "../preview/designName";
import { pinStyle } from "../preview/pinColors";
import { type SentFeedbackMatch, sentFeedbackNotes, sentFeedbackSpot } from "./SentFeedback.logic";
import "./SentFeedback.css";

export function SentFeedbackCard(props: {
  readonly match: SentFeedbackMatch;
  readonly copyMarkdown: string | undefined;
  readonly findActive: boolean;
  readonly tightTop: boolean;
  readonly onOpenPicture: () => void;
  readonly onCopyCapture: (event: React.ClipboardEvent<HTMLDivElement>) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { receipt, image } = props.match;
  const notes = sentFeedbackNotes(receipt.pins);
  const version = receipt.versionNumber;
  const title = receipt.design
    ? receipt.design.number === null
      ? gt`Feedback on the design draft`
      : gt`Feedback on design ${{ name: designName(gt, receipt.design) }}`
    : version === null
      ? gt({ context: "title of feedback sent on a site preview" })`Feedback`
      : gt({
          context: "title of feedback sent on a numbered site preview version",
        })`Feedback on V${{ version }}`;
  const picture = (
    <span data-sent-feedback-picture="">
      <AttachmentImage
        name={image.name}
        mimeType={image.mimeType}
        src={image.previewUrl ?? ""}
        alt=""
        decoding="async"
        loading="lazy"
      />
      {receipt.pins.map((pin, index) => (
        <span
          key={pin.id}
          data-sent-feedback-spot=""
          style={{ ...pinStyle(index + 1), ...sentFeedbackSpot(pin) }}
        >
          {index + 1}
        </span>
      ))}
    </span>
  );

  return (
    <div
      data-sent-feedback=""
      data-sent-feedback-tight-top={props.tightTop ? "" : undefined}
      data-markdown-copy={props.copyMarkdown}
      onCopyCapture={props.onCopyCapture}
    >
      <div data-sent-feedback-head="">
        {image.previewUrl ? (
          <button
            type="button"
            data-sent-feedback-thumb=""
            aria-label={gt`Open full picture, ${{ title }}`}
            onClick={props.onOpenPicture}
          >
            {picture}
          </button>
        ) : (
          <span data-sent-feedback-thumb="" data-sent-feedback-thumb-empty="">
            <T>Picture unavailable</T>
          </span>
        )}
        <div data-sent-feedback-text="">
          <b data-sent-feedback-title="">{title}</b>
          <details
            data-sent-feedback-notes=""
            open={open || props.findActive}
            onToggle={(event) => setOpen(event.currentTarget.open)}
          >
            <summary data-sent-feedback-summary="">
              <span className="sr-only">
                <T>Show all notes</T>
              </span>
              <span data-sent-feedback-chips="" aria-hidden="true">
                {notes.map((note) => (
                  <span key={note.number} data-sent-feedback-chip="">
                    <span data-sent-feedback-number="" style={pinStyle(note.number)}>
                      {note.number}
                    </span>
                    <span data-sent-feedback-name="">{note.shortName}</span>
                  </span>
                ))}
              </span>
              <ChevronDownIcon aria-hidden="true" data-sent-feedback-chevron="" />
            </summary>
            <ol data-sent-feedback-list="" data-thread-find-text="true">
              {notes.map((note) => (
                <li key={note.number}>
                  <span
                    data-sent-feedback-number=""
                    aria-hidden="true"
                    style={pinStyle(note.number)}
                  >
                    {note.number}
                  </span>
                  <span className="sr-only">
                    <T>
                      Note <Var>{note.number}</Var>:
                    </T>
                  </span>
                  <span data-sent-feedback-note="">
                    {note.named ? <b>{note.shortName}</b> : null}
                    {note.named ? " " : null}
                    {note.note}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        </div>
      </div>
    </div>
  );
}
