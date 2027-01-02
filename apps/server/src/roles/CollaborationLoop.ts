import type { RoleHandoff } from "@t3tools/contracts";

const COURTESY = new Set(
  (
    "a all and appreciate appreciated awesome cheers excellent for glad good great happy it job " +
    "looks luck me much nice no perfect problem s so sounds thank thanks that the this to " +
    "very welcome well wonderful work you your"
  ).split(" "),
);

// Whole phrases, because words such as "update" or "next" alone can be a real request.
const IDLE_PHRASES = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${[
    "ok(?:ay)?|got it|understood|acknowledged|noted",
    "(?:(?:i|we)(?:['’]m|['’]re| am| are|['’]ll be| will be) )?(?:still )?" +
      "(?:standing by|on standby|waiting)" +
      "(?: (?:for|on) (?:you|your (?:next )?(?:update|message|reply|response|handoff)))?",
    "ready when you are|you(?:['’]re| are)",
    "(?:nothing|no) (?:further|else|more)(?: (?:action|updates?))?(?: to (?:add|report|do))?" +
      "(?: needed| required)?(?: from (?:me|us)| on (?:my|our) (?:side|end))?",
    "let me know if you need anything(?: else| more)?",
  ].join("|")})(?![\p{L}\p{N}])`,
  "gu",
);

/** Drops only what cannot change the meaning: case, spacing, emphasis and closing punctuation. */
const normalize = (summary: string) =>
  summary
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\*\*|`/g, "")
    .replace(/[.!?,;:…]+(?=\s|$)/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Whether a message only thanks, acknowledges or waits. Any other word makes it real. */
const isChatter = (summary: string) =>
  (
    normalize(summary)
      .replace(IDLE_PHRASES, " ")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).every((word) => COURTESY.has(word));

// "Checks pass" alone is no verdict, because whoever sends work for review says it too.
const VERDICTS = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${[
    "(?:(?:code|design|final|d\\d+) )*(?:(?:re-?)?review|qa) (?:has )?pass(?:ed|es)",
    "(?:(?:d\\d+|code|design|build|changes?|work|everything) )*(?:(?:is|are) )?(?:now )?" +
      "(?:good to go|approved|signed off|ready to (?:merge|ship)|lgtm)",
    "no (?:(?:new|open|other|more|further|remaining) )?(?:defects|issues|bugs|regressions)" +
      "(?: found| remain)?",
  ].join("|")})(?![\p{L}\p{N}])`,
  "gu",
);
const VERDICT_DETAILS = new RegExp(
  String.raw`(?<![\p{L}\p{N}/])(?:${[
    "(?:(?:(\\d+)/\\1|[1-9]\\d*) )?(?:tests|checks) (?:now )?pass(?:ed)?",
    "(?:at|for|on) (?:commit )?(?:[a-f0-9]{7,40}|d\\d+)",
  ].join("|")})(?![\p{L}\p{N}])`,
  "gu",
);

const firstSentence = (summary: string) => summary.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";

/** Whether a message only passes the work. Any other word, such as a condition, makes it real. */
const isPass = (summary: string) => {
  const text = normalize(summary);
  const rest = text.replace(VERDICTS, " ");
  return (
    rest !== text &&
    !summary.includes("?") &&
    (rest.replace(VERDICT_DETAILS, " ").match(/[\p{L}\p{N}]+/gu) ?? []).every(
      (word) => word !== "no" && COURTESY.has(word),
    )
  );
};

const REVIEW = "(?:review|check|verify|test|audit|confirm)";
const REPEAT = new RegExp(
  String.raw`\b(?:again|once more|one more time)\b|\bre-?(?=${REVIEW}\b)`,
  "gu",
);
const ASKS_REVIEW = new RegExp(String.raw`\b${REVIEW}\b`, "u");
const BARE_REVIEW = new RegExp(`^${REVIEW}(?: (?:it|this|that))?$`, "u");

const withoutRepeat = (summary: string) => {
  const text = normalize(summary);
  const once = text.replace(REPEAT, " ");
  return {
    repeats: once !== text,
    request: normalize(once.replace(/\b(?:please|thanks|thank you)\b/gu, " ")),
  };
};

const sameDirection = (a: RoleHandoff, b: RoleHandoff) =>
  a.sourceRoleId === b.sourceRoleId && a.targetRoleId === b.targetRoleId;

const sameCommit = (a: string, b: string) => {
  const [left, right] = [a.toLowerCase(), b.toLowerCase()];
  return left.startsWith(right) || right.startsWith(left);
};

// A task number is local to its board, and an older handoff used the sender's own.
const receiptKey = (h: RoleHandoff) =>
  JSON.stringify([h.receiptLeadId ?? h.threadId, h.receiptId, h.receiptSpecVersion]);

/** Whether a handoff carries work that no earlier one did, whichever role sent it. */
const hasNewEvidence = (handoff: RoleHandoff, older: readonly RoleHandoff[]) => {
  const { commitSha, receiptId, designSnapshotId, noteIds = [] } = handoff;
  return (
    (commitSha !== undefined &&
      !older.some((h) => h.commitSha !== undefined && sameCommit(h.commitSha, commitSha))) ||
    (receiptId !== undefined &&
      !older.some((h) => h.receiptId !== undefined && receiptKey(h) === receiptKey(handoff))) ||
    (designSnapshotId !== undefined &&
      !older.some((h) => h.designSnapshotId === designSnapshotId)) ||
    noteIds.some((id) => !older.some((h) => h.noteIds?.includes(id)))
  );
};

/**
 * Whether a handoff only asks again for a review its recipient just passed. The pass must be the
 * last thing the sender received, because other news or a person's decision is a reason to ask.
 */
const asksAgainAfterPass = (
  candidate: RoleHandoff,
  recent: readonly RoleHandoff[],
  madeProgress: (handoff: RoleHandoff) => boolean,
) => {
  const index = recent.findIndex(
    (h) => h.status === "sent" && h.targetRoleId === candidate.sourceRoleId,
  );
  const reply = recent[index];
  const older = recent.slice(index + 1);
  const asked = older.find((h) => h.status === "sent" && sameDirection(h, candidate));
  if (
    !reply ||
    !asked ||
    reply.sourceRoleId !== candidate.targetRoleId ||
    reply.autoApproved !== true ||
    madeProgress(reply) ||
    hasNewEvidence(reply, older)
  ) {
    return false;
  }
  if (isPass(firstSentence(candidate.summary))) return false;
  const { repeats, request } = withoutRepeat(candidate.summary);
  const sameRequest = ASKS_REVIEW.test(request) && request === withoutRepeat(asked.summary).request;
  if (isPass(reply.summary)) return sameRequest || (repeats && BARE_REVIEW.test(request));
  // Text after the verdict can name open checks, so only the same request on one commit counts.
  return (
    sameRequest &&
    candidate.commitSha !== undefined &&
    reply.commitSha !== undefined &&
    sameCommit(candidate.commitSha, reply.commitSha) &&
    isPass(firstSentence(reply.summary))
  );
};

/**
 * Whether sending `candidate` automatically would only repeat a loop. It must add nothing new, and
 * neither may any handoff that led to it since the sender last said the same. Length never counts.
 *
 * `recent` is newest first, from the candidate's project, without the candidate. `madeProgress`
 * reports work a handoff does not cite, such as uncommitted edits or a person's new message.
 */
export function repeatedHandoff(
  candidate: RoleHandoff,
  recent: readonly RoleHandoff[],
  madeProgress: (handoff: RoleHandoff) => boolean = () => false,
): boolean {
  const chatter = isChatter(candidate.summary);
  const summary = normalize(candidate.summary);
  if (madeProgress(candidate) || hasNewEvidence(candidate, recent)) return false;
  if (asksAgainAfterPass(candidate, recent, madeProgress)) return true;

  // Walking back, only handoffs that reached the sender, directly or through others, led here.
  const upstream = new Set([candidate.sourceRoleId]);
  for (const [index, handoff] of recent.entries()) {
    if (
      sameDirection(handoff, candidate) &&
      (chatter ? isChatter(handoff.summary) : normalize(handoff.summary) === summary)
    ) {
      return true;
    }
    if (handoff.status !== "sent" || !upstream.has(handoff.targetRoleId)) continue;
    // A person sent this one, so the exchange after it is intentional.
    if (handoff.autoApproved !== true) return false;
    const older = recent.slice(index + 1);
    if (madeProgress(handoff) || hasNewEvidence(handoff, older)) return false;
    const text = normalize(handoff.summary);
    if (
      !isChatter(handoff.summary) &&
      !older.some((h) => sameDirection(h, handoff) && normalize(h.summary) === text)
    ) {
      return false;
    }
    upstream.add(handoff.sourceRoleId);
  }
  return false;
}
