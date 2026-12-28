// oxlint-disable-next-line effecttsgo/node-builtin-import -- Watch exactly the validated directories without recursive symlink traversal.
import * as NodeFS from "node:fs";

import {
  KNOWLEDGE_INTERNAL_ROOT_ID,
  KNOWLEDGE_NOTE_PAGE_SIZE,
  type KnowledgeDocument,
  KnowledgeError,
  knowledgeCitation,
  knowledgeRoleNoteId,
  type KnowledgeLookup,
  type KnowledgeLookupInput,
  type KnowledgeMatch,
  type KnowledgeNote,
  type KnowledgeReadInput,
  type KnowledgeState,
  type KnowledgeSubscribeInput,
  type ProjectId,
  RoleCardDraft,
  ThreadId,
} from "@t3tools/contracts";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as EffectScope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { parse } from "yaml";

import { ServerConfig } from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as Scope from "./KnowledgeScope.ts";

type Project = { readonly projectId: ProjectId };
type StateInput = Pick<KnowledgeSubscribeInput, "projectId" | "includeLinkTargets">;
type Search = Project & { readonly query: string; readonly limit?: number };
type RoleGuidanceListener = (
  projectId: ProjectId,
  roleId: string,
  instructions: string | null,
) => Effect.Effect<void>;

export class KnowledgeIndex extends Context.Service<
  KnowledgeIndex,
  {
    readonly search: (input: Search) => Effect.Effect<readonly KnowledgeMatch[], KnowledgeError>;
    readonly lookup: (
      input: KnowledgeLookupInput,
    ) => Effect.Effect<KnowledgeLookup, KnowledgeError>;
    readonly read: (input: KnowledgeReadInput) => Effect.Effect<KnowledgeDocument, KnowledgeError>;
    readonly resolve: (input: Scope.ResolveInput) => Effect.Effect<Scope.Target, KnowledgeError>;
    readonly roleNotes: (input: Project) => Effect.Effect<Scope.RoleNotes, KnowledgeError>;
    readonly onRoleGuidance: (
      listener: RoleGuidanceListener,
    ) => Effect.Effect<void, never, EffectScope.Scope>;
    readonly receiptScopes: (input: Project) => Effect.Effect<Scope.ReceiptScopes, KnowledgeError>;
    readonly state: (input: StateInput) => Effect.Effect<KnowledgeState, KnowledgeError>;
    readonly changes: (input: StateInput) => Stream.Stream<KnowledgeState, KnowledgeError>;
    readonly invalidate: (input: Project) => Effect.Effect<void>;
    /** Re-emits state to subscribers without rescanning, for changes outside the note files. */
    readonly refresh: (input: Project) => Effect.Effect<void>;
  }
>()("t3/knowledge/KnowledgeIndex") {}

const INDEXED_TEXT_LIMIT = 16_384;
const validInstructions = Schema.is(RoleCardDraft.fields.instructions);
const decodeCard = Schema.decodeUnknownEffect(Schema.fromJsonString(RoleCardDraft));
const unavailableRole = () =>
  new KnowledgeError({ message: "This role's instructions could not be read." });

interface Entry {
  readonly note: KnowledgeNote;
  readonly roles: readonly string[];
  readonly revision: string;
  readonly text: string;
  readonly heading: string;
  readonly links: string;
  readonly body: string;
}

type SwarmSpec = Pick<KnowledgeNote, "swarmThreadId" | "swarmSpecVersion">;

interface Snapshot {
  readonly receiptScopes: Scope.ReceiptScopes;
  readonly entries: readonly Entry[];
  readonly state: KnowledgeState;
}

const disabled = (roleNotes: Scope.RoleNotes): Snapshot => ({
  receiptScopes: { indexed: new Map(), roleNotes },
  entries: [],
  state: {
    connected: false,
    policy: "balanced",
    budget: 600,
    mapTokens: 0,
    notes: [],
    receipts: [],
    warnings: [],
  },
});

function oneLine(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function roleNames(value: unknown) {
  const names: readonly unknown[] = Array.isArray(value) ? value : [value];
  return names.map((name) => oneLine(name, 128).toLowerCase()).filter(Boolean);
}

// Captures only reach the vault's top level, so an agent cannot forge a note in this folder.
function swarmSpec(id: string, data: object): SwarmSpec {
  if (
    !id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/swarm/") ||
    !("cq-kind" in data && data["cq-kind"] === "swarm-spec") ||
    !("cq-thread" in data && typeof data["cq-thread"] === "string") ||
    !("cq-spec-version" in data && typeof data["cq-spec-version"] === "number")
  )
    return {};
  const thread = data["cq-thread"].trim();
  const version = data["cq-spec-version"];
  if (!thread || !Number.isSafeInteger(version) || version < 1) return {};
  return { swarmThreadId: ThreadId.make(thread), swarmSpecVersion: version };
}

function metadata(
  id: string,
  content: string,
  modifiedAt: number,
  pinned: boolean,
  roleGuidance: boolean,
) {
  const start = content.slice(0, INDEXED_TEXT_LIMIT).replace(/^\uFEFF/, "");
  const header = /^---\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*\r?$/m.exec(start);
  let title = "";
  let summary = "";
  let roles: readonly string[] = [];
  let swarm: SwarmSpec = {};
  let body = start;
  if (header?.index === 0) {
    body = start.slice(header[0].length);
    try {
      const data: unknown = parse(header[1]!, { maxAliasCount: 0, logLevel: "silent" });
      if (data && typeof data === "object") {
        if ("title" in data) title = oneLine(data.title, 120);
        if ("summary" in data) summary = oneLine(data.summary, 180);
        if (!summary && "description" in data) summary = oneLine(data.description, 180);
        if ("cq-roles" in data) roles = roleNames(data["cq-roles"]);
        swarm = swarmSpec(id, data);
      }
    } catch {
      // Invalid optional metadata still leaves a readable Markdown document.
    }
  }
  const links = new Set<string>();
  for (const match of start.matchAll(/\[\[([^\]#|\r\n]{1,180})(?:[#|][^\]\r\n]*)?\]\]/g)) {
    const link = match[1]!.trim();
    if (link.split("/").every(Scope.validSegment)) links.add(link);
    if (links.size === 12) break;
  }
  const note: KnowledgeNote = {
    id,
    title:
      title ||
      oneLine(/^#\s+(.+)$/m.exec(body)?.[1], 120) ||
      id.split("/").at(-1)!.slice(0, -3).slice(0, 120),
    summary:
      summary ||
      oneLine(
        body.split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#")),
        180,
      ),
    links: [...links],
    modifiedAt,
    pinned,
    ...(roleGuidance && { roleGuidance: true }),
    ...swarm,
  };
  return { note, roles };
}

function toEntry(
  id: string,
  { content, modifiedAt }: Awaited<ReturnType<typeof Scope.readFile>>,
  pinned: boolean,
  roleGuidance: boolean,
): Entry {
  const { note, roles } = metadata(id, content, modifiedAt, pinned, roleGuidance);
  const text = content.slice(0, INDEXED_TEXT_LIMIT);
  return {
    note,
    roles,
    revision: Scope.hash(content),
    text,
    heading: (id + " " + note.title + " " + note.summary).toLowerCase(),
    links: note.links.join(" ").toLowerCase(),
    body: text.toLowerCase().replaceAll("\\", "/"),
  };
}

// One role's guidance must not steer other threads unless the user pinned that note.
const shared = ({ note }: Entry) => note.pinned || !note.roleGuidance;

function compactMap(entries: readonly Entry[], budget: number) {
  let map = "";
  let count = 0;
  for (const { note } of entries) {
    const links = note.links.slice(0, 2).map((link) => "[[" + link + "]]");
    const line = [knowledgeCitation(note.id), note.title, note.summary.slice(0, 80), ...links]
      .filter(Boolean)
      .join(" | ");
    const next = map ? map + "\n" + line : line;
    if (estimateTextTokens(next) > budget) continue;
    map = next;
    if (++count >= 30) break;
  }
  return { map, mapTokens: estimateTextTokens(map) };
}

const stopWords = new Set([
  "the",
  "and",
  "are",
  "can",
  "for",
  "how",
  "this",
  "with",
  "what",
  "from",
  "our",
  "that",
  "you",
  "please",
  "check",
]);

const commonPromptWords = new Set([
  "an",
  "as",
  "at",
  "be",
  "by",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "to",
  "we",
]);

function rank(entries: readonly Entry[], query: string, automatic = false) {
  const normalized = query.slice(0, 8000).toLowerCase().replaceAll("\\", "/");
  const terms = [...new Set(normalized.match(/[\p{L}\p{N}_-]+(?:[./][\p{L}\p{N}_-]+)*/gu))]
    .filter(
      (word) =>
        word.length > 1 && !stopWords.has(word) && !(automatic && commonPromptWords.has(word)),
    )
    .slice(0, 24);
  if (!terms.length) return [];
  const ranked: Array<{ entry: Entry; score: number; offset: number }> = [];
  for (const entry of entries) {
    let score = 0;
    let offset = -1;
    for (const term of terms) {
      const start = entry.body.indexOf(term);
      const weight = term.includes("/") ? 5 : 1;
      if (entry.heading.includes(term)) score += 8 * weight;
      if (entry.links.includes(term)) score += 5 * weight;
      if (start !== -1) {
        score += 2 * weight;
        if (offset < 0 || weight > 1) offset = start;
      }
    }
    if (score) ranked.push({ entry, score, offset });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

function excerpt(entry: Entry, offset = 0, limit = 600): KnowledgeMatch {
  const start = Math.max(0, offset - 160);
  return {
    note: entry.note,
    snippet: entry.text.slice(start, start + limit),
    revision: entry.revision,
  };
}

async function scan(
  projectId: ProjectId,
  config: Scope.Config,
  mappings: readonly Scope.Mapping[],
  roleNotes: Scope.RoleNotes,
  watchDirectory: (path: string) => void,
  signal: AbortSignal,
): Promise<Snapshot> {
  const warnings = new Set<string>();
  const warn = (reason: string) => warnings.add(reason);
  const { project } = config;
  if (mappings.length !== project.mappings.length)
    warn("A knowledge folder is unavailable or unsafe.");
  const notes = new Map<string, Entry>();
  let bytes = 0;
  async function add(id: string, path: string, pinned: boolean) {
    const file = await Scope.readFile(path);
    bytes += Buffer.byteLength(file.content);
    notes.set(id, toEntry(id, file, pinned, roleNotes.has(id)));
  }

  // Visit pins before the bounded traversal so file order cannot displace them.
  for (const noteId of project.pins) {
    if (signal.aborted) break;
    try {
      const target = await Scope.resolveTarget(config, { projectId, mode: "read", noteId });
      await add(noteId, target.path, true);
    } catch {
      warn("A pinned knowledge note is unavailable.");
    }
  }
  for await (const { path, id } of Scope.entries(mappings, watchDirectory, warn, signal)) {
    if (notes.has(id)) continue;
    if (notes.size >= 1500 || bytes >= 8_000_000) {
      warn("The knowledge index limit was reached.");
      break;
    }
    try {
      await add(id, path, false);
    } catch {
      warn("Some knowledge notes could not be indexed.");
    }
  }
  const entries = [...notes.values()];
  const incoming = new Map<string, number>();
  for (const { note } of entries) {
    for (const link of note.links) {
      const key = link.split("/").at(-1)!.toLowerCase().replace(/\.md$/, "");
      incoming.set(key, (incoming.get(key) ?? 0) + 1);
    }
  }
  const popularity = (entry: Entry) => incoming.get(entry.note.title.toLowerCase()) ?? 0;
  entries.sort(
    (a, b) =>
      Number(b.note.pinned) - Number(a.note.pinned) ||
      popularity(b) - popularity(a) ||
      b.note.modifiedAt - a.note.modifiedAt ||
      a.note.id.localeCompare(b.note.id),
  );
  // A previously used root id can be remapped to a different directory.
  const scopes = mappings
    .map((mapping) => ({ prefix: mapping.prefix, key: Scope.scopeKey(mapping) }))
    .toSorted((a, b) => b.prefix.length - a.prefix.length);
  const receiptScopes = new Map<string, string>();
  for (const { note } of entries) {
    const mapping = scopes.find(({ prefix }) => note.id.startsWith(prefix));
    if (mapping) receiptScopes.set(note.id, mapping.key);
  }
  const { mapTokens } = compactMap(entries.filter(shared), project.budget);
  return {
    entries,
    receiptScopes: { indexed: receiptScopes, roleNotes },
    state: {
      ...Scope.captureState(projectId, config, mappings),
      connected: mappings.length > 0,
      policy: project.policy,
      budget: project.budget,
      mapTokens,
      notes: entries
        .slice(0, Math.max(KNOWLEDGE_NOTE_PAGE_SIZE, project.pins.length))
        .map(({ note }) => note),
      receipts: [],
      warnings: [...warnings],
    },
  };
}

interface Cached {
  readonly key: string;
  readonly identity: string;
  readonly watchers: Map<string, NodeFS.FSWatcher>;
  snapshot?: Snapshot;
  dirty: boolean;
  unwatched: boolean;
}

const make = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const platform = yield* HostProcess.Platform;
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const fs = yield* FileSystem.FileSystem;
  const stateDir = yield* fs.realPath((yield* ServerConfig).stateDir).pipe(Effect.orDie);
  const lock = yield* KeyedLock.make<ProjectId>();
  const cache = new Map<ProjectId, Cached>();
  const listeners = new Map<ProjectId, Set<PubSub.PubSub<void>>>();
  const guidanceListeners = new Set<RoleGuidanceListener>();
  const onRoleGuidance = Effect.fn("KnowledgeIndex.onRoleGuidance")(function* (
    listener: RoleGuidanceListener,
  ) {
    yield* Effect.acquireRelease(
      Effect.sync(() => guidanceListeners.add(listener)),
      () => Effect.sync(() => guidanceListeners.delete(listener)),
    );
  });

  // RoleStore writes through this index. Read its ownership rows directly, including archived roles.
  const roleNotes = Effect.fn("KnowledgeIndex.roleNotes")(function* ({ projectId }: Project) {
    if (!sql) return Scope.roleNotes([], platform);
    const rows = yield* sql<{ role_id: string }>`
      SELECT role_id FROM cq_roles WHERE project_id = ${projectId} ORDER BY role_id
    `.pipe(Effect.mapError(unavailableRole));
    return Scope.roleNotes(
      rows.map(({ role_id }) => role_id),
      platform,
    );
  });

  function notify(id: ProjectId) {
    for (const listener of listeners.get(id) ?? []) PubSub.publishUnsafe(listener, undefined);
  }

  function drop(id: ProjectId) {
    const cached = cache.get(id);
    if (!cached) return;
    cache.delete(id);
    for (const watcher of cached.watchers.values()) watcher.close();
  }

  function trimCache(limit: number) {
    for (const id of cache.keys()) {
      if (cache.size <= limit) return;
      if (!listeners.has(id)) drop(id);
    }
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const id of cache.keys()) drop(id);
    }),
  );
  const settingsUpdates = yield* settings.subscribeChanges;
  yield* settingsUpdates.pipe(
    Stream.runForEach((next) =>
      Effect.sync(() => {
        for (const id of new Set([...cache.keys(), ...listeners.keys()])) {
          if (cache.get(id)?.key === Scope.settingsFor(next, id, stateDir)?.key) continue;
          drop(id);
          notify(id);
        }
      }),
    ),
    Effect.forkScoped,
  );

  const configFor = Effect.fn("KnowledgeIndex.configFor")(function* (projectId: ProjectId) {
    const current = yield* settings.getSettings.pipe(
      Effect.tapError(() => Effect.logWarning("Could not retrieve knowledge settings.")),
      Effect.mapError(() => new KnowledgeError({ message: "Knowledge settings are unavailable." })),
    );
    return Scope.settingsFor(current, projectId, stateDir);
  });

  const load = Effect.fn("KnowledgeIndex.load")(function* (projectId: ProjectId) {
    const config = yield* configFor(projectId);
    const owned = yield* roleNotes({ projectId });
    if (!config) {
      drop(projectId);
      return disabled(owned);
    }
    const mappings = yield* Effect.promise(() => Scope.mappingsFor(config));
    const identity = mappings.map(({ prefix, identity }) => prefix + identity).join("\0");
    if ((yield* configFor(projectId))?.key !== config.key) return disabled(owned);
    const current = cache.get(projectId);
    if (
      current?.snapshot &&
      !current.dirty &&
      !current.unwatched &&
      current.key === config.key &&
      current.snapshot.receiptScopes.roleNotes.key === owned.key &&
      current.identity === identity
    ) {
      cache.delete(projectId);
      cache.set(projectId, current);
      return current.snapshot;
    }
    drop(projectId);
    trimCache(7);
    const cached: Cached = {
      key: config.key,
      identity,
      watchers: new Map(),
      dirty: false,
      unwatched: false,
    };
    cache.set(projectId, cached);
    const changed = () => {
      if (cached.dirty || cache.get(projectId) !== cached) return;
      cached.dirty = true;
      notify(projectId);
    };
    const watchDirectory = (path: string) => {
      if (cached.watchers.has(path) || cache.get(projectId) !== cached) return;
      try {
        const watcher = NodeFS.watch(path, { persistent: false }, changed);
        watcher.on("error", changed);
        cached.watchers.set(path, watcher);
      } catch {
        cached.unwatched = true;
      }
    };
    const snapshot = yield* Effect.tryPromise({
      try: (signal) => scan(projectId, config, mappings, owned, watchDirectory, signal),
      catch: () => new KnowledgeError({ message: "The knowledge index could not be read." }),
    });
    if ((yield* configFor(projectId))?.key !== config.key) {
      if (cache.get(projectId) === cached) drop(projectId);
      return disabled(owned);
    }
    cached.snapshot = snapshot;
    return snapshot;
  });

  const get = Effect.fn("KnowledgeIndex.get")(function* (projectId: ProjectId) {
    return yield* lock.withLock(projectId, load(projectId));
  });
  const state = Effect.fn("KnowledgeIndex.state")(function* ({
    projectId,
    includeLinkTargets,
  }: StateInput) {
    const { state, entries } = yield* get(projectId);
    if (!includeLinkTargets || state.notes.length < KNOWLEDGE_NOTE_PAGE_SIZE) return state;
    const moreLinkTargets = entries.slice(state.notes.length).map(({ note }) => ({
      id: note.id,
      title: note.title,
      ...(note.swarmThreadId !== undefined && { swarmThreadId: note.swarmThreadId }),
      ...(note.swarmSpecVersion !== undefined && { swarmSpecVersion: note.swarmSpecVersion }),
    }));
    return { ...state, moreLinkTargets };
  });
  const changes = (input: StateInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const bus = yield* PubSub.sliding<void>(1);
        const subscription = yield* PubSub.subscribe(bus);
        const group = listeners.get(input.projectId) ?? new Set<PubSub.PubSub<void>>();
        group.add(bus);
        listeners.set(input.projectId, group);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            group.delete(bus);
            if (!group.size) listeners.delete(input.projectId);
            trimCache(8);
          }),
        );
        return Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)).pipe(
          Stream.mapEffect(() => state(input)),
        );
      }),
    );

  const invalidate = Effect.fn("KnowledgeIndex.invalidate")(({ projectId }: Project) =>
    Effect.sync(() => {
      drop(projectId);
      notify(projectId);
    }),
  );

  const refresh = Effect.fn("KnowledgeIndex.refresh")(({ projectId }: Project) =>
    Effect.sync(() => notify(projectId)),
  );

  const resolve = Effect.fn("KnowledgeIndex.resolve")(function* (input: Scope.ResolveInput) {
    const config = yield* configFor(input.projectId);
    if (!config) return yield* new KnowledgeError({ message: "No knowledge folder is mapped." });
    const target = yield* Effect.tryPromise({
      try: () => Scope.resolveTarget(config, input),
      catch: () =>
        new KnowledgeError({
          message: "The knowledge note is unavailable or outside the permitted folder.",
        }),
    });
    if ((yield* configFor(input.projectId))?.key !== config.key) {
      return yield* new KnowledgeError({ message: "The knowledge scope changed." });
    }
    if (
      Scope.inInternalFolder(target.noteId, Scope.ROLES_FOLDER) &&
      (yield* roleNotes(input)).has(target.noteId)
    ) {
      return { ...target, roleGuidance: true as const };
    }
    return target;
  });

  const read = Effect.fn("KnowledgeIndex.read")(function* (input: KnowledgeReadInput) {
    const target = yield* resolve({ ...input, mode: "read" });
    const { content, modifiedAt } = yield* Effect.tryPromise({
      try: () => Scope.readFile(target.path),
      catch: () => new KnowledgeError({ message: "The knowledge note could not be read." }),
    });
    return {
      content,
      revision: Scope.hash(content),
      note: metadata(input.noteId, content, modifiedAt, target.pinned, target.roleGuidance === true)
        .note,
    };
  });

  const search = Effect.fn("KnowledgeIndex.search")(function* ({
    projectId,
    query,
    limit = 20,
  }: Search) {
    const { entries } = yield* get(projectId);
    const size = Math.max(1, Math.min(100, limit));
    if (!query.trim()) return entries.slice(0, size).map((entry) => excerpt(entry));
    return rank(entries, query)
      .slice(0, size)
      .map(({ entry, offset }) => excerpt(entry, offset));
  });

  const readGuidance = Effect.fn("KnowledgeIndex.readGuidance")(function* (
    projectId: ProjectId,
    role: string,
    snapshot: Snapshot,
  ) {
    const id = knowledgeRoleNoteId(role);
    if (!sql || !snapshot.receiptScopes.roleNotes.has(id)) return undefined;
    const name = Scope.roleNoteName(role);
    if (!name) return undefined;
    const pinned = snapshot.entries.some(({ note }) => note.id === id && note.pinned);
    // Retry a concurrent replacement, then use only this project's last valid card.
    const file = yield* Effect.tryPromise({
      try: () => Scope.readRoleNote(stateDir, projectId, name),
      catch: unavailableRole,
    }).pipe(
      Effect.retry({ times: 2 }),
      Effect.orElseSucceed(() => null),
    );
    const text = file && Scope.roleNoteText(file.content);
    const instructions = text !== null && validInstructions(text) ? text : null;
    for (const listener of guidanceListeners) yield* listener(projectId, role, instructions);
    if (file && instructions !== null) {
      return { ...toEntry(id, file, pinned, true), text: instructions };
    }
    const [row] = yield* sql<{ card_json: string }>`
      SELECT card_json FROM cq_roles WHERE project_id = ${projectId} AND role_id = ${role}
    `.pipe(Effect.mapError(unavailableRole));
    if (!row) return yield* unavailableRole();
    const card = yield* decodeCard(row.card_json).pipe(Effect.mapError(unavailableRole));
    if (card.slug !== role) return yield* unavailableRole();
    return toEntry(id, { content: card.instructions, modifiedAt: 0 }, pinned, true);
  });

  const lookup = Effect.fn("KnowledgeIndex.lookup")(function* ({
    projectId,
    query,
    mode,
    selection,
    roleId,
  }: KnowledgeLookupInput) {
    const snapshot = yield* get(projectId);
    const { entries: indexed, state } = snapshot;
    // Role metadata means nothing until a role is active, and never hides a note the user picks.
    const role = mode === "picker" ? undefined : roleId?.toLowerCase();
    const picked = new Set(selection?.include);
    const guidance = role ? yield* readGuidance(projectId, role, snapshot) : undefined;
    const offered = (entry: Entry) =>
      entry.note.id !== guidance?.note.id &&
      (mode === "picker" ||
        picked.has(entry.note.id) ||
        (shared(entry) && (!role || !entry.roles.length || entry.roles.includes(role))));
    const entries = [...indexed.filter(offered), ...(guidance ? [guidance] : [])];
    const standing = (entry: Entry) => entry.note.pinned || entry === guidance;
    const excluded = new Set(selection?.exclude);
    const visible = entries.filter(({ note }) => !excluded.has(note.id));
    if (mode === "picker") {
      // Unlike automatic context, explicit filename searches include short words and pinned notes.
      const term = query.trim().toLowerCase().replaceAll("\\", "/");
      const matches = visible
        .filter(
          ({ note }) =>
            note.title.toLowerCase().includes(term) ||
            note.id
              .slice(note.id.indexOf("/") + 1)
              .toLowerCase()
              .includes(term),
        )
        .slice(0, 80)
        .map(({ note }) => ({ note, snippet: "" }));
      return { map: "", mapTokens: 0, pins: [], matches };
    }
    const pinned = visible.filter(standing);
    const available = new Map(
      visible.filter((entry) => !standing(entry)).map((entry) => [entry.note.id, entry]),
    );
    const selected: Entry[] = [];
    for (const id of selection?.include ?? []) {
      const entry = available.get(id);
      if (entry) {
        selected.push(entry);
        available.delete(id);
      }
    }
    // Keep the original suggestions when a user removes a pill or explicitly attaches one.
    const ranked = rank(
      entries.filter((entry) => !standing(entry)),
      query,
      true,
    );
    const offsets = new Map(ranked.map(({ entry, offset }) => [entry.note.id, offset]));
    const suggested = ranked.slice(0, 3).filter(({ entry }) => available.has(entry.note.id));
    const pinCount = pinned.filter((entry) => entry !== guidance).length;
    const pinLimit = Math.min(4096, Math.floor(16_384 / Math.max(1, pinCount)));
    const noteLimit = Math.min(
      1600,
      Math.floor(8192 / Math.max(1, selected.length + suggested.length)),
    );
    // A long list of manual picks must not shrink automatic matches below a useful excerpt.
    const automaticLimit = Math.max(600, noteLimit);
    return {
      ...compactMap(visible, state.budget),
      pins: pinned.map((entry) =>
        excerpt(entry, 0, entry === guidance ? INDEXED_TEXT_LIMIT : pinLimit),
      ),
      matches: [
        ...selected.map((entry) => excerpt(entry, offsets.get(entry.note.id) ?? 0, noteLimit)),
        ...suggested.map(({ entry, offset }) => excerpt(entry, offset, automaticLimit)),
      ],
    };
  });
  return KnowledgeIndex.of({
    search,
    lookup,
    read,
    resolve,
    roleNotes,
    onRoleGuidance,
    state,
    changes,
    invalidate,
    refresh,
    receiptScopes: Effect.fn("KnowledgeIndex.receiptScopes")(({ projectId }: Project) =>
      get(projectId).pipe(Effect.map((snapshot) => snapshot.receiptScopes)),
    ),
  });
});

export const layer = Layer.effect(KnowledgeIndex, make);
