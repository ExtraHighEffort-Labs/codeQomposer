import {
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type KnowledgeNote,
  type TicketRecord,
  type TicketSpec,
} from "@t3tools/contracts";
import { truncate } from "@t3tools/shared/String";

/** Spec copies the server writes. Only the server can change them. */
export function isSwarmNote({ id }: Pick<KnowledgeNote, "id">) {
  return id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/swarm/");
}

type Topic = "goal" | "decisions" | "acceptance";

function headingTopic(heading: string): Topic | null {
  // Listed under another label, an excluded item would read as something that was decided.
  if (/\b(?:non-?goals?|out of scope)\b/i.test(heading)) return null;
  if (
    /\b(?:decisions?|rationale|trade-?offs?|contracts?|constraints?|architecture|approach)\b/i.test(
      heading,
    )
  )
    return "decisions";
  if (/\b(?:acceptance|success criteria|definition of done)\b/i.test(heading)) return "acceptance";
  return /\b(?:goals?|objectives?|overview|summary|purpose)\b/i.test(heading) ? "goal" : null;
}

/** The list items and paragraphs of a note with their topic. Code blocks and tables are left out. */
function markdownPoints(content: string) {
  const points: { topic: Topic | null; text: string }[] = [];
  let open: (typeof points)[number] | undefined;
  let section: { level: number; topic: Topic | null } = { level: 0, topic: "goal" };
  let title: string | undefined;
  let headings = 0;
  let fence: string | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = /^(?:```|~~~)/.exec(line)?.[0];
    if (marker && (!fence || fence === marker)) {
      fence = fence ? undefined : marker;
      open = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const text = heading[2]!;
      const topic = headingTopic(text);
      open = undefined;
      // "# Passkey approach" names the spec. "# Goal" is already its first section.
      if (headings++ === 0 && level === 1 && (!topic || /\s/.test(text))) {
        title = text;
        section = { level, topic: "goal" };
      } else if (
        topic ||
        level <= section.level ||
        section.topic === null ||
        section.topic === "goal"
      ) {
        section = { level, topic };
      }
      continue;
    }
    if (!line || line.startsWith("|") || /^(?:[-*_]\s*){3,}$/.test(line)) {
      open = undefined;
      continue;
    }
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)?.[1];
    if (!item && open) {
      open.text += " " + line;
      continue;
    }
    open = { topic: section.topic, text: item ?? line };
    points.push(open);
  }
  return { title, points };
}

/**
 * A starting point for a decision note: the spec's goal, decisions and criteria as short points,
 * then what each verified task reported. The full spec already has its own note.
 */
export function swarmKnowledgeDraft(
  spec: Pick<TicketSpec, "content">,
  verified: readonly Pick<TicketRecord, "title" | "summary">[],
  labels: { readonly decisions: string; readonly acceptance: string; readonly results: string },
) {
  const { title, points } = markdownPoints(spec.content);
  const seen = new Set<string>();
  const fresh = (text: string) => {
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const pick = (topic: Topic, limit: number) =>
    points
      .filter((point) => point.topic === topic && fresh(point.text))
      .slice(0, limit)
      .map((point) => truncate(point.text, 300));
  const section = (label: string, lines: readonly string[]) =>
    lines.length ? "## " + label + "\n\n" + lines.map((line) => "- " + line).join("\n") : "";

  const goal = pick("goal", 1);
  const decisions = pick("decisions", 8);
  const acceptance = pick("acceptance", 6);
  const results = verified.map((ticket) => {
    const summary = markdownPoints(ticket.summary ?? "")
      .points.map((point) => point.text)
      .filter(fresh)
      .slice(0, 2)
      .join(" ");
    return "**" + ticket.title + "**" + (summary && ": " + truncate(summary, 400));
  });
  return {
    title,
    body: [
      ...goal,
      section(labels.decisions, decisions),
      section(labels.acceptance, acceptance),
      section(labels.results, results),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
