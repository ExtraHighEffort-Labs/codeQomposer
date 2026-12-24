import {
  AudioLinesIcon,
  CircleAlertIcon,
  CirclePauseIcon,
  HandIcon,
  HourglassIcon,
  MessageCircleIcon,
  PencilLineIcon,
  ShieldCheckIcon,
  UnplugIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { PlanStateGlyph } from "../chat/PlanStateGlyph";
import type { PostcardRowTag } from "./PostcardRow.logic";
import "./PostcardRow.css";

// Done and failed have their own glyphs, shared with card rows.
const TAG_ICONS: Record<Exclude<PostcardRowTag, "unread" | "failed">, LucideIcon> = {
  approval: ShieldCheckIcon,
  input: MessageCircleIcon,
  action: HandIcon,
  request: MessageCircleIcon,
  connecting: UnplugIcon,
  reconnecting: UnplugIcon,
  offline: UnplugIcon,
  preparing: AudioLinesIcon,
  working: AudioLinesIcon,
  waiting: HourglassIcon,
  limited: CircleAlertIcon,
  draft: PencilLineIcon,
  stopped: CirclePauseIcon,
};

function TagIcon({ tag }: { tag: PostcardRowTag }) {
  if (tag === "unread") return <PlanStateGlyph state="done" />;
  if (tag === "failed") return <PlanStateGlyph state="failed" />;
  const Icon = TAG_ICONS[tag];
  return <Icon aria-hidden />;
}

/** The word is never color alone, and the row's accessible name repeats it. */
export function PostcardRowStatus({
  tag,
  label,
  children,
}: {
  tag: PostcardRowTag;
  label: ReactNode;
  /** Stays whole beside a label that is cut short. */
  children?: ReactNode;
}) {
  return (
    <span data-row-tag={tag}>
      <TagIcon tag={tag} />
      <span className="truncate">{label}</span>
      {children}
    </span>
  );
}
