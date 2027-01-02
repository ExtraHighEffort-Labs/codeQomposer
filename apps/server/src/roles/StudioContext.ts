import {
  type KnowledgeNoteId,
  knowledgeCitation,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProjectRole,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type RoleBinding,
  type RoleTeam,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { STUDIO_ROOM_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { stripAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";

import type { DesignSandbox } from "../design/DesignSandbox.ts";
import { inInternalFolder, ROLES_FOLDER } from "../knowledge/KnowledgeScope.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { clip, withoutPrivateValues } from "./RoleMemoryMerge.ts";
import type { RoleStore } from "./RoleStore.ts";
import {
  type Draft,
  draftPosts,
  noteIdsOf,
  readSnapshots,
  savedDesigns,
  type ThreadView,
  withUnsavedAnswers,
} from "./StudioProjection.ts";

/** Each teammate's newest runs. */
const RUN_LIMIT = 80;
/** Bytes of history one turn may carry. A recap also leaves room for the chat's own history. */
const MAX_BYTES = 48_000;
const MIN_BYTES = 16_000;
const DEFAULT_CONTEXT_WINDOW = 128_000;
/** Characters of an older message in a recap, and of a message that waits for the next turn. */
const SHORT_TEXT = 600;
const PREVIEW_TEXT = 300;
const PREVIEW_COUNT = 3;
const LINK_LIMIT = 12;
const LINK_LENGTH = 200;
const REMEMBERED_MESSAGES = 8_192;
const REMEMBERED_SESSIONS = 256;

const LINKS =
  /\[\[[^\]\n]{1,200}\]\]|\[[^\]\n]{1,200}\]\([^)\s]{1,300}\)|https?:\/\/[^\s)>\]]{1,300}|\bD[1-9]\d{0,3}\b|\bSpec v[1-9]\d*\b/g;

interface Entry {
  /** Changes when the text does, so a corrected message is sent again. */
  readonly key: string;
  readonly time: number;
  readonly threadId: ThreadId;
  readonly speaker: string;
  /** The role a request was addressed to. */
  readonly to?: string;
  readonly text: string;
  /** The answer was cut off. Every part of it says so. */
  readonly interrupted: boolean;
  readonly links: readonly string[];
}

interface Chat {
  readonly entries: readonly Entry[];
  /** Older runs exist that were not read. */
  readonly older: boolean;
}

interface Delivered {
  readonly nativeId: string | null;
  readonly compaction: string | undefined;
  readonly rolledBack: number;
  /** Characters told of each message. Undefined until a turn with a recap completes. */
  readonly seen: ReadonlyMap<string, number> | undefined;
  /** Sent, but only counted once its turn completes. */
  readonly sent: { readonly runId: RunId; readonly told: ReadonlyMap<string, number> };
}

type Projections = Pick<ProjectionStoreV2Shape, "getThreadRecords">;
type Designs = Pick<DesignSandbox["Service"], "snapshotIndex" | "state">;

const settledAt = ({ status, completedAt, requestedAt }: OrchestrationV2Run) =>
  status === "completed" ||
  status === "interrupted" ||
  status === "failed" ||
  status === "cancelled"
    ? (completedAt ?? requestedAt)
    : null;

/** The one current chat of every other active role. Earlier chats are not part of the team's talk. */
function teammates({ roles, bindings }: RoleTeam, speaker: ProjectRole, threadId: ThreadId) {
  const current = roles.find(({ id }) => id === speaker.id);
  if (!current || current.archived || current.primaryThreadId !== threadId) return null;
  return roles.flatMap((role) => {
    if (role.archived || role.id === speaker.id) return [];
    const binding = bindings.find(
      (item) => item.roleId === role.id && item.threadId === role.primaryThreadId,
    );
    return binding && !binding.archived ? [{ binding, name: role.name }] : [];
  });
}

const isPublicNote = (noteId: KnowledgeNoteId) => !inInternalFolder(noteId, ROLES_FOLDER);

function draftEntries(
  { message, sender, runs, reply }: Draft,
  view: ThreadView,
  name: string,
  nameOf: (roleId: string) => string | undefined,
): Entry[] {
  // A queued message withdrawn before it ran asked nobody anything.
  if (!reply && runs.every(({ run }) => run.startedAt === null)) return [];
  const { threadId } = message;
  const entry = (
    source: OrchestrationV2ConversationMessage,
    fields: Pick<Entry, "speaker" | "to" | "links">,
    text: string,
    interrupted = false,
  ): Entry => ({
    ...fields,
    links: fields.links.slice(-LINK_LIMIT).map((link) => clip(link, LINK_LENGTH)),
    interrupted,
    key: `${source.id}:${Hash.string(JSON.stringify([text, fields.links, interrupted]))}`,
    time: DateTime.toEpochMillis(source.createdAt),
    threadId,
    text,
  });
  const handoff = message.context?.roleHandoff;
  const author =
    handoff?.origin === "human"
      ? undefined
      : handoff
        ? (nameOf(handoff.sourceRoleId) ?? handoff.sourceName)
        : sender && (nameOf(sender) ?? sender);
  const request = entry(
    message,
    {
      speaker: author ?? "User",
      to: name,
      links: [
        ...noteIdsOf(message).filter(isPublicNote).map(knowledgeCitation),
        ...message.attachments.map((file) => `${withoutPrivateValues(file.name)} (attached file)`),
      ],
    },
    // A handoff's own text also holds the review steps its agent reads.
    withoutPrivateValues(
      (handoff?.summary ?? stripAttachmentOnlyBootstrapPrompt(message.text)).trim(),
    ),
  );

  const links = [
    ...savedDesigns(view, runs).map(({ id, number, title }) => {
      const label = title === `D${number}` ? title : `D${number} ${withoutPrivateValues(title)}`;
      return `${label} (design snapshot ${id})`;
    }),
    ...runs.flatMap(({ items }) =>
      items.flatMap((item) =>
        item.type === "system_notice" && item.work?.kind === "artifact"
          ? [
              `${withoutPrivateValues(item.work.title)} (artifact ${item.work.artifactId}, version ${item.work.version})`,
            ]
          : [],
      ),
    ),
  ];
  if (!reply && links.length === 0) return [request];
  const unfinished = (reply?.run ?? runs.at(-1)!.run).status !== "completed";
  const text = withoutPrivateValues(reply?.message.text.trim() ?? "");
  const answer = entry(reply?.message ?? message, { speaker: name, links }, text, unfinished);
  return [request, reply ? answer : { ...answer, key: `${answer.key}:work` }];
}

const readChat = Effect.fn("Studio.readChat")(function* (
  projections: Projections,
  designs: Designs | undefined,
  { binding, name }: { readonly binding: RoleBinding; readonly name: string },
  team: RoleTeam,
  before: DateTime.Utc,
) {
  const { threadId } = binding;
  const empty: Chat = { entries: [], older: false };
  const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
    latestRunLimit: RUN_LIMIT,
  });
  if (
    thread.projectId !== team.projectId ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.handoff?.state === "departed"
  ) {
    return empty;
  }
  // What settled after the request was sent waits for this role's next turn.
  const settled = runs.filter((run) => {
    const time = settledAt(run);
    return time !== null && DateTime.isLessThan(time, before);
  });
  if (settled.length === 0) return empty;
  const ids = settled.map(({ id }) => id);
  const { messages, turnItems } = yield* projections.getThreadRecords(
    threadId,
    ["messages", "turnItems"],
    {
      messageRunIds: ids,
      messageRoles: ["user", "assistant"],
      turnItemRunIds: ids,
      turnItemTypes: ["system_notice", "assistant_message"],
    },
  );
  const messagesByRun = Map.groupBy(withUnsavedAnswers(messages, turnItems), ({ runId }) => runId);
  const itemsByRun = Map.groupBy(turnItems, ({ runId }) => runId);
  const view: ThreadView = {
    runs: new Map(
      settled.map((run) => [
        run.id,
        {
          run,
          messages: messagesByRun.get(run.id) ?? [],
          items: itemsByRun.get(run.id) ?? [],
          checkpoint: undefined,
        },
      ]),
    ),
    snapshots: designs
      ? yield* readSnapshots(designs, threadId).pipe(Effect.orElseSucceed(() => []))
      : [],
    specArtifactId: undefined,
  };
  const roleOf = new Map(
    team.bindings.filter(({ studio }) => studio).map((item) => [item.threadId, item.roleId]),
  );
  const names = new Map(team.roles.map((role) => [role.id, role.name]));
  const entries = draftPosts(view, roleOf, binding).flatMap((draft) =>
    draftEntries(draft, view, name, (roleId) => names.get(roleId)),
  );
  return { entries, older: runs.length === RUN_LIMIT } satisfies Chat;
});

/** What the provider gets. A message must not be able to close the context block around it. */
const serialize = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
const sizeOf = (item: object) => Buffer.byteLength(serialize(item)) + 1;
const linked = (links: readonly string[]) => (links.length > 0 ? { links } : {});
const said = ({ speaker, to, interrupted }: Entry, text: string) => ({
  speaker,
  to,
  text: !interrupted ? text : text === "" ? "[interrupted]" : `[interrupted] ${text}`,
});
const whole = (entry: Entry) => ({ ...said(entry, entry.text), ...linked(entry.links) });

/** The largest number up to `limit` that fits, or 0. */
function most(limit: number, fits: (count: number) => boolean) {
  let low = 0;
  let high = limit;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

function shorten(entry: Entry, length: number) {
  const text = clip(entry.text, length);
  if (text === entry.text) return whole(entry);
  const written = (entry.text.match(LINKS) ?? []).filter((link) => !/\.memory\b/i.test(link));
  const links = [...new Set([...entry.links, ...written])].slice(0, LINK_LIMIT);
  return { ...said(entry, text), shortened: true, threadId: entry.threadId, ...linked(links) };
}

interface Plan {
  readonly lines: readonly string[];
  /** How much of each message the role will have been told. */
  readonly told: ReadonlyMap<string, number>;
}

/** Newest messages whole, older ones short with their links, and the oldest left out. */
function recap(entries: readonly Entry[], limit: number): Plan {
  const items: object[] = [];
  const forShort = limit / 4;
  let left = limit;
  let shortened = false;
  for (const entry of entries.toReversed()) {
    let item: object = whole(entry);
    const size = sizeOf(item);
    if (size > (items.length === 0 ? left : left - forShort)) {
      const length =
        items.length === 0
          ? most(entry.text.length, (count) => sizeOf(shorten(entry, count)) <= left - forShort)
          : SHORT_TEXT;
      item = shorten(entry, length);
      if (sizeOf(item) > left) break;
      shortened ||= "shortened" in item;
    }
    items.push(item);
    left -= sizeOf(item);
  }
  const omitted = entries.length - items.length;
  return {
    lines: [
      "Recap of the team chat so far:",
      ...(omitted > 0 ? [`Left out: ${omitted} older messages.`] : []),
      ...(shortened ? ["Messages marked shortened have their full text in threadId."] : []),
      serialize(items.reverse()),
    ],
    // The gaps are named above. Sending them later would replay the whole history.
    told: new Map(entries.map(({ key, text }) => [key, text.length])),
  };
}

/**
 * Whole messages in order until one does not fit. That one and those after it wait for the next
 * turn. Only a message too long for any turn is split, so every turn moves on.
 */
function news(entries: readonly Entry[], seen: ReadonlyMap<string, number>, limit: number): Plan {
  const forPreviews = limit / 8;
  const items: object[] = [];
  const told = new Map<string, number>();
  let left = limit - forPreviews;
  let waiting: readonly Entry[] = [];
  let unfinished = false;
  for (const [index, entry] of entries.entries()) {
    const { key, text } = entry;
    const from = seen.get(key) ?? 0;
    const part = (to: number) => ({
      ...said(entry, text.slice(from, to)),
      part: `characters ${from + 1} to ${to} of ${text.length}`,
      ...(to === text.length ? linked(entry.links) : {}),
    });
    const rest = from === 0 ? whole(entry) : part(text.length);
    if (sizeOf(rest) <= left) {
      items.push(rest);
      told.set(key, text.length);
      left -= sizeOf(rest);
      continue;
    }
    if (index > 0) {
      waiting = entries.slice(index);
      break;
    }
    const count = most(text.length - from - 1, (size) => sizeOf(part(from + size)) <= left);
    const end = from + Math.max(count, 1);
    const to = end > from + 1 && /[\uD800-\uDBFF]/.test(text[end - 1]!) ? end - 1 : end;
    items.push(part(to));
    told.set(key, to);
    waiting = entries.slice(1);
    unfinished = true;
    break;
  }
  return {
    lines: [
      "New team messages since your last completed turn:",
      ...(unfinished ? ["The rest of this message comes on your next turn."] : []),
      serialize(items),
      ...previewsOf(waiting, forPreviews),
    ],
    told,
  };
}

/** The current request may be about the newest message, so a role hears that it exists. */
function previewsOf(waiting: readonly Entry[], limit: number) {
  if (waiting.length === 0) return [];
  const previews: object[] = [];
  let left = limit;
  for (const entry of waiting.slice(-PREVIEW_COUNT).toReversed()) {
    const item = { ...said(entry, clip(entry.text, PREVIEW_TEXT)), threadId: entry.threadId };
    if (sizeOf(item) > left) break;
    previews.push(item);
    left -= sizeOf(item);
  }
  return [
    `Not sent yet: ${waiting.length} newer messages. They come on your next turn. If this request depends on one, read its threadId with t3_thread_read. The newest begin:`,
    serialize(previews.reverse()),
  ];
}

function planFor(
  chats: readonly Chat[],
  seen: ReadonlyMap<string, number> | undefined,
  limits: { readonly recap: number; readonly news: number },
): Plan {
  const isTold = ({ key, text }: Entry) => (seen?.get(key) ?? -1) >= text.length;
  const unread = chats
    .flatMap(({ entries }) => entries)
    .filter((entry) => !isTold(entry))
    .sort((a, b) => a.time - b.time);
  if (unread.length === 0) {
    return { lines: [seen ? "No new team messages." : "No team messages yet."], told: new Map() };
  }
  const missed = chats.some(
    ({ entries, older }) => older && entries[0] !== undefined && !isTold(entries[0]),
  );
  const { lines, told } = seen ? news(unread, seen, limits.news) : recap(unread, limits.recap);
  return {
    lines: [...(missed ? ["Messages older than these are not included."] : []), ...lines],
    told,
  };
}

/**
 * Sends each role what its teammates said since its last completed turn. A turn that failed or was
 * stopped sends the same again, and what did not fit in one turn follows in the next. The record is in
 * memory, so a restart, a compaction or a new native session starts again from a bounded recap.
 */
export function makeStudioDelivery() {
  const sessions = new Map<string, Delivered>();
  return Effect.fn("Studio.context")(
    function* (input: {
      readonly store: Pick<RoleStore["Service"], "team">;
      readonly projections: Projections;
      readonly designs?: Designs | undefined;
      readonly role: ProjectRole;
      readonly message: Pick<OrchestrationV2ConversationMessage, "threadId" | "createdAt">;
      readonly runId: RunId;
      /** The chat's runs as the turn starts. A run missing here is an older completed one. */
      readonly runs: readonly Pick<OrchestrationV2Run, "id" | "status">[];
      readonly providerThreadId: string;
      readonly compaction: string | undefined;
      readonly fresh: boolean;
      /** Tokens the model holds, when known. */
      readonly contextWindow?: number | undefined;
      /** What the turn already sends, which shares the host's input limit with the history. */
      readonly promptBytes: number;
    }) {
      const { role, runs, runId, compaction } = input;
      const { threadId, createdAt } = input.message;
      const team = yield* input.store.team({ projectId: role.projectId });
      const peers = teammates(team, role, threadId);
      if (!peers) return undefined;
      const chats = yield* Effect.forEach(
        peers,
        (peer) =>
          // An unread chat is not marked as sent, so the next turn has it.
          readChat(input.projections, input.designs, peer, team, createdAt).pipe(
            Effect.orElseSucceed((): Chat => ({ entries: [], older: false })),
          ),
        { concurrency: 3 },
      );
      const key = [role.projectId, threadId, input.providerThreadId].join("\n");
      const previous = sessions.get(key);
      const rolledBack = runs.filter(({ status }) => status === "rolled_back").length;
      const seenBy = (nativeId: string | null) => {
        if (
          input.fresh ||
          !previous ||
          // Some providers name the native session only after its first turn.
          (previous.nativeId !== null && previous.nativeId !== nativeId) ||
          previous.compaction !== compaction ||
          previous.rolledBack !== rolledBack
        ) {
          return undefined;
        }
        const { seen, sent } = previous;
        const status = runs.find(({ id }) => id === sent.runId)?.status ?? "completed";
        return sent.runId !== runId && status === "completed"
          ? new Map([...(seen ?? []), ...sent.told])
          : seen;
      };
      const window = input.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
      const free =
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS -
        Buffer.byteLength(STUDIO_ROOM_INSTRUCTIONS) -
        input.promptBytes;
      if (free < MIN_BYTES) {
        // Nothing is recorded, so the next turn sends what this one would have.
        return {
          context: () =>
            `${STUDIO_ROOM_INSTRUCTIONS}\nThis request left no room for team messages. New ones come on your next turn.`,
          accepted: () => {},
        };
      }
      const bounded = (bytes: number) => Math.max(MIN_BYTES, Math.min(MAX_BYTES, bytes, free));
      const limits = { recap: bounded(window / 4), news: bounded(window / 2) };
      // The context and what is recorded of it come from the same plan.
      const plan = (nativeId: string | null) => planFor(chats, seenBy(nativeId), limits);
      return {
        context: (nativeId: string | null) =>
          [STUDIO_ROOM_INSTRUCTIONS, ...plan(nativeId).lines].join("\n"),
        /** Pass the native ID that the sent context was built for. */
        accepted: (nativeId: string | null) => {
          const seen = seenBy(nativeId);
          const { told } = plan(nativeId);
          sessions.delete(key);
          sessions.set(key, {
            nativeId,
            compaction,
            rolledBack,
            seen: seen && new Map([...seen].slice(-REMEMBERED_MESSAGES)),
            sent: { runId, told },
          });
          if (sessions.size > REMEMBERED_SESSIONS) {
            sessions.delete(sessions.keys().next().value!);
          }
        },
      };
    },
    Effect.orElseSucceed(() => undefined),
  );
}
