import { useGT } from "gt-react";
import { ArrowRight, CircleAlert, MessageCircleQuestion, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

import type { useInboxList } from "./InboxList";
import { InboxAge, InboxDraft } from "./InboxReel";
import { PostcardArt, postcardBackground } from "./PostcardArt";
import "./InboxQueue.css";

type QueueRows = ReturnType<typeof useInboxList>["rows"];

export function InboxQueue({
  rows,
  position,
  stage,
  select,
}: {
  rows: QueueRows;
  position: number;
  stage: ReactNode;
  select: (index: number) => void;
}) {
  const gt = useGT();
  return (
    <ul data-ib-queue="" aria-label={gt`Requests`}>
      {rows.map(({ reel: row, artwork, stopped, decision }, index) => {
        if (stage && index === position) return <li key={row.key}>{stage}</li>;
        const approval = row.kind === "approval";
        const question = row.kind === "question";
        const Icon = stopped ? CircleAlert : approval ? ShieldCheck : MessageCircleQuestion;
        const type = stopped
          ? gt`Stopped`
          : approval
            ? gt`Approval`
            : question
              ? gt`Question`
              : gt`Guest message`;
        const action =
          row.history || row.snoozed || decision === "sent" || decision === "sending"
            ? gt`View`
            : approval
              ? gt`Review`
              : question
                ? gt`Answer`
                : gt`View`;
        return (
          <li key={row.key}>
            <button
              type="button"
              data-ib-request=""
              data-inbox-row={row.key}
              data-index={index}
              data-kind={stopped ? "stopped" : row.kind}
              aria-current={index === position || undefined}
              onClick={() => select(index)}
            >
              <span data-ib-stamp="" aria-hidden>
                <span
                  data-fi-scene="tile"
                  data-postcard={postcardBackground(artwork, row.projectKey)}
                >
                  {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
                </span>
              </span>
              <span data-ib-subject="">
                <span data-ib-topic="">
                  <strong dir="auto">{row.title}</strong>
                  <span dir="auto">{row.project}</span>
                </span>
                <span data-ib-excerpt="">
                  {row.snoozed ? gt`Snoozed until ${{ time: row.summary }}` : row.summary}
                  {" · "}
                  <bdi>{row.machine}</bdi>
                </span>
              </span>
              <span data-ib-request-type="">
                <Icon size={14} aria-hidden />
                {type}
              </span>
              {row.draftKey && <InboxDraft draftKey={row.draftKey} />}
              <InboxAge timestamp={row.timestamp} />
              <span data-ib-review="">
                {action}
                <ArrowRight size={14} aria-hidden />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
