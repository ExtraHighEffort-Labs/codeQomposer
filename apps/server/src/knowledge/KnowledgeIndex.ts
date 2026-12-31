// oxlint-disable-next-line effecttsgo/node-builtin-import -- Watch exactly the validated directories without recursive symlink traversal.
import * as NodeFS from "node:fs";

import {
  isKnowledgeDesignNoteId,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  KNOWLEDGE_NOTE_PAGE_SIZE,
  type KnowledgeDocument,
  KnowledgeError,
  knowledgeCitation,
  knowledgeRoleMemoryNoteId,
  knowledgeRoleNoteId,
  type KnowledgeLookupInput,
  type KnowledgeMatch,
  type KnowledgeNote,
  type KnowledgeReadInput,
  type KnowledgeState,
  type KnowledgeSubscribeInput,
  type ProjectId,
  ROLE_MEMORY_LIMIT,
  RoleCardDraft,
  ThreadId,
} from "@t3tools/contracts";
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
import type { KnowledgeContext } from "./KnowledgeDelivery.ts";
import { designNoteSource } from "./KnowledgeDesignMirror.ts";
import * as Scope from "./KnowledgeScope.ts";
import * as Search from "./KnowledgeSearch.ts";

type Project = { readonly projectId: ProjectId };
type StateInput = Pick<KnowledgeSubscribeInput, "projectId" | "includeLinkTargets">;
type SearchInput = Project & {
  readonly query: string;
  readonly limit?: number;
  readonly reader?: Scope.AgentReader;
};
type RoleGuidanceListener = (
  projectId: ProjectId,
  roleId: string,
  instructions: string | null,
) => Effect.Effect<void>;

export class KnowledgeIndex extends Context.Service<
  KnowledgeIndex,
  {
    readonly search: (
      input: SearchInput,
    ) => Effect.Effect<readonly KnowledgeMatch[], KnowledgeError>;
    readonly lookup: (
      input: KnowledgeLookupInput,
    ) => Effect.Effect<KnowledgeContext, KnowledgeError>;
    readonly read: (
      input: KnowledgeReadInput,
      reader?: Scope.AgentReader,
    ) => Effect.Effect<KnowledgeDocument, KnowledgeError>;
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

const LINK_LIMIT = 256;
const validInstructions = Schema.is(RoleCardDraft.fields.instructions);
const decodeCard = Schema.decodeUnknownEffect(Schema.fromJsonString(RoleCardDraft));
const unavailableRole = () =>
  new KnowledgeError({ message: "This role's instructions could not be read." });

interface Entry {
  readonly note: KnowledgeNote;
  readonly roleName: string | undefined;
  readonly roles: readonly string[];
  readonly revision: string;
  readonly text: string;
  readonly header: string;
  /** Where the text after the frontmatter begins. */
  readonly body: number;
  readonly links: readonly string[];
  /** Built on the first search and kept until the note changes. */
  index?: Search.NoteIndex;
}

type SwarmSpec = Pick<KnowledgeNote, "swarmThreadId" | "swarmSpecVersion">;

interface Snapshot {
  readonly receiptScopes: Scope.ReceiptScopes;
  readonly entries: readonly Entry[];
  /** Older specs, and older designs nobody approved. A person can find them, but nothing suggests them. */
  readonly superseded: ReadonlySet<string>;
  readonly incoming: ReadonlyMap<string, number>;
  readonly state: KnowledgeState;
}

const disabled = (roleNotes: Scope.RoleNotes): Snapshot => ({
  receiptScopes: { indexed: new Map(), roleNotes },
  entries: [],
  superseded: new Set(),
  incoming: new Map(),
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

/** Notes that replace each other: a Swarm's specs, or the designs of one chat. */
function versionOf({ swarmThreadId, swarmSpecVersion, design }: Partial<KnowledgeNote>) {
  if (design) {
    const { threadId, number, approved } = design;
    return { series: "design:" + threadId, version: number, kept: approved };
  }
  return swarmThreadId === undefined || swarmSpecVersion === undefined
    ? undefined
    : { series: "spec:" + swarmThreadId, version: swarmSpecVersion, kept: false };
}
type Version = NonNullable<ReturnType<typeof versionOf>>;

interface Owned extends Pick<KnowledgeNote, "roleGuidance" | "roleMemory"> {
  /** The card name of the role whose memory this is. */
  readonly roleName?: string;
}

function owned(roleNotes: Scope.RoleNotes, id: string): Owned {
  const roleMemory = roleNotes.memoryOf(id);
  const roleName = roleMemory === undefined ? undefined : roleNotes.nameOf(roleMemory);
  return {
    ...(roleNotes.has(id) && { roleGuidance: true }),
    ...(roleMemory !== undefined && { roleMemory }),
    ...(roleName !== undefined && { roleName }),
  };
}

function memoryTitle(roleId: string, roleName: string | undefined) {
  if (roleName) return roleName + " memory";
  const name = roleId.replaceAll("-", " ").trim();
  return name.charAt(0).toUpperCase() + name.slice(1) + " memory";
}

function wikilinks(text: string) {
  const links = new Set<string>();
  for (const match of text.matchAll(/\[\[([^\]#|\r\n]{1,180})(?:[#|][^\][\r\n]*)?\]\]/g)) {
    const link = match[1]!.trim();
    if (link.split("/").every(Scope.validSegment)) links.add(link);
    if (links.size === LINK_LIMIT) break;
  }
  return [...links];
}

function metadata(id: string, header: string) {
  let title = "";
  let summary = "";
  let roles: readonly string[] = [];
  let source: SwarmSpec | Pick<KnowledgeNote, "design"> = {};
  if (header) {
    try {
      const data: unknown = parse(header, { maxAliasCount: 0, logLevel: "silent" });
      if (data && typeof data === "object") {
        if ("title" in data) title = oneLine(data.title, 120);
        if ("summary" in data) summary = oneLine(data.summary, 180);
        if (!summary && "description" in data) summary = oneLine(data.description, 180);
        if ("cq-roles" in data) roles = roleNames(data["cq-roles"]);
        source = designNoteSource(id, data) ?? swarmSpec(id, data);
      }
    } catch {
      // Invalid optional metadata still leaves a readable Markdown document.
    }
  }
  return { title, summary, roles, source };
}

function toEntry(
  id: string,
  { content, modifiedAt }: Awaited<ReturnType<typeof Scope.readFile>>,
  pinned: boolean,
  { roleName, ...owner }: Owned,
  revision = Scope.hash(content),
): Entry {
  const { header, body } = Search.splitFrontmatter(content);
  const { title, summary, roles, source } = metadata(id, header);
  const links = wikilinks(content);
  const { roleMemory } = owner;
  const prose = content.slice(body);
  const note: KnowledgeNote = {
    id,
    title:
      title ||
      oneLine(Search.firstTitle(content, body), 120) ||
      (roleMemory === undefined
        ? id.split("/").at(-1)!.slice(0, -3).slice(0, 120)
        : memoryTitle(roleMemory, roleName)),
    summary:
      summary ||
      oneLine(
        /^(?!#)[ \t]*\S.*$/m.exec(
          roleMemory === undefined ? prose : Scope.roleMemoryText(prose),
        )?.[0],
        180,
      ),
    links: links.slice(0, 12),
    modifiedAt,
    pinned,
    ...owner,
    ...source,
  };
  return { note, roleName, roles, revision, text: content, header, body, links };
}

// Most rescans follow one edit, so unchanged notes keep their parsed text and search index.
function reuse(
  previous: Entry | undefined,
  id: string,
  file: Awaited<ReturnType<typeof Scope.readFile>>,
  pinned: boolean,
  owner: Owned,
) {
  const revision = Scope.hash(file.content);
  if (
    previous?.revision !== revision ||
    previous.note.roleMemory !== owner.roleMemory ||
    previous.roleName !== owner.roleName ||
    previous.note.roleGuidance !== owner.roleGuidance
  )
    return toEntry(id, file, pinned, owner, revision);
  const { modifiedAt } = file;
  return { ...previous, note: { ...previous.note, modifiedAt, pinned } };
}

const notePath = (id: string) => id.slice(id.indexOf("/") + 1);
const linkKey = (link: string) => link.split("/").at(-1)!.toLowerCase().replace(/\.md$/, "");

const INDEX_BATCH = 65_536;
const NOTE_LIMIT = 1500;
const BYTE_LIMIT = 8_000_000;

/** Indexes notes not searched yet, pausing between batches and inside long notes for other work. */
const searchable = Effect.fn("KnowledgeIndex.searchable")(function* (entries: readonly Entry[]) {
  let work = 0;
  for (const entry of entries) {
    if (entry.index) continue;
    const { note, links, header, text, body } = entry;
    const steps = Search.indexing({
      title: note.title,
      summary: note.summary,
      path: notePath(note.id),
      links,
      header,
      text,
      body,
    });
    let step = steps.next();
    for (; !step.done; step = steps.next()) {
      work += step.value;
      if (work < INDEX_BATCH) continue;
      yield* Effect.yieldNow;
      work = 0;
    }
    entry.index = step.value;
  }
  return entries.flatMap((entry) => {
    const { index, text, note } = entry;
    return index ? [{ entry, index, text, title: note.title }] : [];
  });
});

// One role's guidance must not steer other threads unless the user pinned that note.
const shared = ({ note }: Entry) =>
  !Scope.isRoleMemory(note) && (note.pinned || !note.roleGuidance);

const MONTH = 30 * 24 * 60 * 60 * 1000;

function mapOrder(
  entries: readonly Entry[],
  incoming: ReadonlyMap<string, number>,
  role?: { readonly id: string; readonly links: ReadonlySet<string> },
  relevance?: ReadonlyMap<string, number>,
) {
  // Ages are relative to the newest note, so the order depends on the notes and not on the clock.
  let newest = 0;
  let popular = 1;
  const facts = entries.map((entry) => {
    const { title, id, modifiedAt } = entry.note;
    const names = [title.toLowerCase(), linkKey(id)];
    const links = Math.max(...names.map((name) => incoming.get(name) ?? 0));
    newest = Math.max(newest, modifiedAt);
    popular = Math.max(popular, links);
    return { entry, links, linked: names.some((name) => role?.links.has(name)) };
  });
  return facts
    .map(({ entry, links, linked }) => ({
      entry,
      score:
        (role && entry.roles.includes(role.id) ? 2 : 0) +
        (linked ? 1.5 : 0) +
        3 * (relevance?.get(entry.note.id) ?? 0) +
        1 / (1 + (newest - entry.note.modifiedAt) / MONTH) +
        Math.log1p(links) / Math.log1p(popular),
    }))
    .sort(
      (a, b) =>
        Number(b.entry.note.pinned) - Number(a.entry.note.pinned) ||
        b.score - a.score ||
        b.entry.note.modifiedAt - a.entry.note.modifiedAt ||
        a.entry.note.id.localeCompare(b.entry.note.id),
    )
    .map(({ entry }) => entry);
}

function compactMap(entries: readonly Entry[], budget: number) {
  const lines: string[] = [];
  let bytes = -1;
  for (const { note } of entries) {
    const links = note.links.slice(0, 2).map((link) => "[[" + link + "]]");
    const line = [knowledgeCitation(note.id), note.title, note.summary.slice(0, 80), ...links]
      .filter(Boolean)
      .join(" | ");
    const size = Buffer.byteLength(line) + 1;
    // The same estimate as estimateTextTokens, without measuring the whole map for each note.
    if (Math.ceil((bytes + size) / 4) > budget) continue;
    lines.push(line);
    bytes += size;
    if (lines.length === 30) break;
  }
  return { lines, mapTokens: Math.ceil(Math.max(0, bytes) / 4) };
}

function excerpt(entry: Entry, limit = 600) {
  return { note: entry.note, snippet: Search.opening(entry.text, limit), revision: entry.revision };
}

type Ranked = Search.Searchable & { readonly entry: Entry; readonly hit: Search.Hit };

function section({ entry, hit, ...source }: Ranked, limit = 600) {
  return {
    note: entry.note,
    revision: entry.revision,
    ...Search.excerptNote(source, hit, limit),
  };
}

/** Reads the spec and design versions among files that will not all fit, so the order can respect them. */
async function versionsIn(files: readonly Scope.VaultFile[], signal: AbortSignal) {
  const versions = new Map<string, Version>();
  for (const { id, path } of files) {
    if (signal.aborted) break;
    if (!Scope.inInternalFolder(id, "swarm") && !isKnowledgeDesignNoteId(id)) continue;
    const file = await Scope.readFile(path, Scope.KNOWLEDGE_MAX_READ_BYTES).catch(() => undefined);
    if (!file) continue;
    const version = versionOf(metadata(id, Search.splitFrontmatter(file.content).header).source);
    if (version) versions.set(id, version);
  }
  return versions;
}

async function scan(
  projectId: ProjectId,
  config: Scope.Config,
  mappings: readonly Scope.Mapping[],
  roleNotes: Scope.RoleNotes,
  previous: ReadonlyMap<string, Entry>,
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
  async function add(id: string, path: string, pinned: boolean, limit: number) {
    const file = await Scope.readFile(path, limit);
    bytes += Buffer.byteLength(file.content);
    notes.set(id, reuse(previous.get(id), id, file, pinned, owned(roleNotes, id)));
  }

  // Visit pins before the bounded traversal so file order cannot displace them.
  for (const noteId of project.pins) {
    if (signal.aborted) break;
    try {
      const target = await Scope.resolveTarget(config, { projectId, mode: "read", noteId });
      // Every pin is indexed, but once pins fill the index only the ordinary size is accepted.
      const limit =
        bytes < BYTE_LIMIT ? Scope.KNOWLEDGE_MAX_READ_BYTES : Scope.KNOWLEDGE_MAX_NOTE_BYTES;
      await add(noteId, target.path, true, limit);
    } catch {
      warn("A pinned knowledge note is unavailable.");
    }
  }
  const files = (await Scope.listFiles(mappings, watchDirectory, warn, signal)).filter(
    ({ id }) => !notes.has(id),
  );
  const crowded =
    notes.size + files.length > NOTE_LIMIT ||
    files.reduce((sum, { size }) => sum + size, bytes) > BYTE_LIMIT;
  const known = crowded ? await versionsIn(files, signal) : new Map<string, never>();
  const latest = new Map<string, number>();
  const saw = ({ series, version }: Version) =>
    latest.set(series, Math.max(version, latest.get(series) ?? 0));
  const isReplaced = ({ series, version, kept }: Version) => !kept && version < latest.get(series)!;
  for (const version of known.values()) saw(version);
  const replaced = ({ id }: Scope.VaultFile) => {
    const version = known.get(id);
    return version && isReplaced(version) ? version.version : undefined;
  };
  // Replaced versions go last, newest version first, whatever their file dates say.
  const queue = files
    .toSorted((a, b) => (replaced(b) ?? Infinity) - (replaced(a) ?? Infinity) || 0)
    .map((file) => ({ ...file, waited: false }));
  const omitted = new Set<string>();
  let longBytes = 0;
  for (const file of queue) {
    if (signal.aborted) break;
    const { id, path, size, waited } = file;
    const version = known.get(id);
    if (version && !version.kept && omitted.has(version.series)) continue;
    const long = size > Scope.KNOWLEDGE_MAX_NOTE_BYTES;
    // Long notes get half the index, then whatever the short ones leave.
    if (long && !version && !waited && longBytes + size > BYTE_LIMIT / 2) {
      queue.push({ ...file, waited: true });
      continue;
    }
    if (notes.size >= NOTE_LIMIT || bytes + size > BYTE_LIMIT) {
      warn("The knowledge index limit was reached.");
      if (version) omitted.add(version.series);
      continue;
    }
    try {
      await add(id, path, false, Scope.KNOWLEDGE_MAX_READ_BYTES);
      if (long) longBytes += size;
    } catch {
      warn("Some knowledge notes could not be indexed.");
    }
  }
  const entries = [...notes.values()];
  const versions = entries.flatMap(({ note }) => {
    const version = versionOf(note);
    return version ? [{ id: note.id, ...version }] : [];
  });
  for (const version of versions) saw(version);
  const superseded = new Set(versions.filter(isReplaced).map(({ id }) => id));
  const incoming = new Map<string, number>();
  for (const { links } of entries) {
    for (const key of new Set(links.map(linkKey))) incoming.set(key, (incoming.get(key) ?? 0) + 1);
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
  const pageSize = Math.max(KNOWLEDGE_NOTE_PAGE_SIZE, project.pins.length);
  const { mapTokens } = compactMap(
    mapOrder(
      entries.filter((entry) => shared(entry) && !superseded.has(entry.note.id)),
      incoming,
    ),
    project.budget,
  );
  return {
    entries,
    superseded,
    incoming,
    receiptScopes: { indexed: receiptScopes, roleNotes },
    state: {
      ...Scope.captureState(projectId, config, mappings),
      connected: mappings.length > 0,
      policy: project.policy,
      budget: project.budget,
      mapTokens,
      // Lookup never returns role memory, so the note browser can only find it here.
      notes: entries
        .filter(({ note }, index) => index < pageSize || Scope.isRoleMemory(note))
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
    const rows = yield* sql<{ id: string; name: string | null; archived: number }>`
      SELECT role_id AS id, archived,
        CASE WHEN json_valid(card_json) THEN json_extract(card_json, '$.name') END AS name
      FROM cq_roles WHERE project_id = ${projectId} ORDER BY role_id
    `.pipe(Effect.mapError(unavailableRole));
    return Scope.roleNotes(
      rows.map((row) => ({ ...row, archived: row.archived === 1 })),
      platform,
    );
  });

  function notify(id: ProjectId) {
    for (const listener of listeners.get(id) ?? []) PubSub.publishUnsafe(listener, undefined);
  }

  function unwatch({ watchers }: Cached) {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  }

  function drop(id: ProjectId) {
    const cached = cache.get(id);
    if (!cached) return;
    cache.delete(id);
    unwatch(cached);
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
    const reserved = yield* roleNotes({ projectId });
    if (!config) {
      drop(projectId);
      return disabled(reserved);
    }
    const mappings = yield* Effect.promise(() => Scope.mappingsFor(config));
    const identity = mappings.map(({ prefix, identity }) => prefix + identity).join("\0");
    if ((yield* configFor(projectId))?.key !== config.key) return disabled(reserved);
    const current = cache.get(projectId);
    if (
      current?.snapshot &&
      !current.dirty &&
      !current.unwatched &&
      current.key === config.key &&
      current.snapshot.receiptScopes.roleNotes.key === reserved.key &&
      current.identity === identity
    ) {
      cache.delete(projectId);
      cache.set(projectId, current);
      return current.snapshot;
    }
    const previous = new Map(current?.snapshot?.entries.map((entry) => [entry.note.id, entry]));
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
      try: (signal) =>
        scan(projectId, config, mappings, reserved, previous, watchDirectory, signal),
      catch: () => new KnowledgeError({ message: "The knowledge index could not be read." }),
    });
    if ((yield* configFor(projectId))?.key !== config.key) {
      if (cache.get(projectId) === cached) drop(projectId);
      return disabled(reserved);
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
    const listed = new Set(state.notes.map(({ id }) => id));
    const moreLinkTargets = entries
      .filter(({ note }) => !listed.has(note.id))
      .map(({ note }) => ({
        id: note.id,
        title: note.title,
        ...(note.swarmThreadId !== undefined && { swarmThreadId: note.swarmThreadId }),
        ...(note.swarmSpecVersion !== undefined && { swarmSpecVersion: note.swarmSpecVersion }),
        ...(note.design && { design: note.design }),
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
      const cached = cache.get(projectId);
      if (cached?.snapshot) {
        cached.dirty = true;
        unwatch(cached);
      } else {
        drop(projectId);
      }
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
    if (!Scope.inInternalFolder(target.noteId, Scope.ROLES_FOLDER)) return target;
    return { ...target, ...owned(yield* roleNotes(input), target.noteId) };
  });

  const read = Effect.fn("KnowledgeIndex.read")(function* (
    input: KnowledgeReadInput,
    reader?: Scope.AgentReader,
  ) {
    const { path, pinned, roleGuidance, roleMemory, roleName } = yield* resolve({
      ...input,
      mode: "read",
    });
    const unreadable = () =>
      new KnowledgeError({ message: "The knowledge note could not be read." });
    if (!Scope.canRead(reader, roleMemory)) return yield* unreadable();
    const file = yield* Effect.tryPromise({
      try: () => Scope.readFile(path, Scope.KNOWLEDGE_MAX_READ_BYTES),
      catch: unreadable,
    });
    const { note, revision } = toEntry(input.noteId, file, pinned, {
      ...(roleGuidance && { roleGuidance }),
      ...(roleMemory !== undefined && { roleMemory }),
      ...(roleName !== undefined && { roleName }),
    });
    return { content: file.content, revision, note };
  });

  const rank = Effect.fn("KnowledgeIndex.rank")(function* (
    entries: readonly Entry[],
    query: string,
    automatic: boolean,
  ) {
    if (!query.trim()) return [];
    const sources = yield* searchable(entries);
    return Search.searchNotes(sources, query, automatic).map((hit): Ranked => ({
      ...sources[hit.note]!,
      hit,
    }));
  });

  const search = Effect.fn("KnowledgeIndex.search")(function* ({
    projectId,
    query,
    limit = 20,
    reader,
  }: SearchInput) {
    const snapshot = yield* get(projectId);
    const entries = snapshot.entries.filter(({ note }) => Scope.canRead(reader, note.roleMemory));
    const size = Math.max(1, Math.min(100, limit));
    if (!query.trim()) return entries.slice(0, size).map((entry) => excerpt(entry));
    const ranked = yield* rank(entries, query, false);
    return ranked.slice(0, size).map((match) => section(match));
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
      return { ...toEntry(id, file, pinned, { roleGuidance: true }), text: instructions };
    }
    const [row] = yield* sql<{ card_json: string }>`
      SELECT card_json FROM cq_roles WHERE project_id = ${projectId} AND role_id = ${role}
    `.pipe(Effect.mapError(unavailableRole));
    if (!row) return yield* unavailableRole();
    const card = yield* decodeCard(row.card_json).pipe(Effect.mapError(unavailableRole));
    if (card.slug !== role) return yield* unavailableRole();
    return toEntry(id, { content: card.instructions, modifiedAt: 0 }, pinned, {
      roleGuidance: true,
    });
  });

  // Memory is helpful but optional, so nothing about it can fail a turn.
  const readMemory = Effect.fn("KnowledgeIndex.readMemory")(function* (
    projectId: ProjectId,
    role: string,
    snapshot: Snapshot,
  ) {
    const id = knowledgeRoleMemoryNoteId(role);
    const name = Scope.roleMemoryName(role);
    if (!name || snapshot.receiptScopes.roleNotes.memoryOf(id) !== role) return undefined;
    const file = yield* Effect.tryPromise({
      try: () => Scope.readRoleNote(stateDir, projectId, name),
      catch: unavailableRole,
    }).pipe(
      Effect.retry({ times: 2 }),
      Effect.orElseSucceed(() => null),
    );
    const text = file ? Scope.roleMemoryText(file.content) : "";
    if (!file || !text) return undefined;
    const pinned = snapshot.entries.some(({ note }) => note.id === id && note.pinned);
    return { ...toEntry(id, file, pinned, owned(snapshot.receiptScopes.roleNotes, id)), text };
  });

  const lookup = Effect.fn("KnowledgeIndex.lookup")(function* ({
    projectId,
    query,
    mode,
    selection,
    roleId,
  }: KnowledgeLookupInput) {
    const snapshot = yield* get(projectId);
    const { incoming, state, superseded } = snapshot;
    const indexed = snapshot.entries.filter(({ note }) => !Scope.isRoleMemory(note));
    // Role metadata means nothing until a role is active, and never hides a note the user picks.
    const role = mode === "picker" ? undefined : roleId?.toLowerCase();
    const picked = new Set(selection?.include);
    const guidance = role ? yield* readGuidance(projectId, role, snapshot) : undefined;
    const memory = role ? yield* readMemory(projectId, role, snapshot) : undefined;
    const own = (entry: Entry) => entry.note.id === guidance?.note.id;
    const suits = (entry: Entry) =>
      !own(entry) && shared(entry) && (!role || !entry.roles.length || entry.roles.includes(role));
    const offered = indexed.filter((entry) => suits(entry) && !superseded.has(entry.note.id));
    const offeredIds = new Set(offered.map(({ note }) => note.id));
    const entries = indexed.filter(
      (entry) =>
        mode === "picker" ||
        offeredIds.has(entry.note.id) ||
        (entry.note.pinned && suits(entry)) ||
        (picked.has(entry.note.id) && !own(entry)),
    );
    const excluded = new Set(selection?.exclude);
    const included = ({ note }: Entry) => !excluded.has(note.id);
    const visible = entries.filter(included);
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
    const pinned = visible.filter(({ note }) => note.pinned);
    const standing = [guidance, memory].filter((entry) => entry !== undefined).filter(included);
    const available = new Map(
      visible.filter(({ note }) => !note.pinned).map((entry) => [entry.note.id, entry]),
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
    const ranked = yield* rank(
      entries.filter(({ note }) => !note.pinned),
      query,
      true,
    );
    const found = new Map(ranked.map((match) => [match.entry.note.id, match]));
    const suggested = ranked
      .filter(({ entry, hit }) => hit.relevant && offeredIds.has(entry.note.id))
      .slice(0, 3)
      .filter(({ entry }) => available.has(entry.note.id));
    const pinLimit = Math.min(4096, Math.floor(16_384 / Math.max(1, pinned.length)));
    const noteLimit = Math.min(
      1600,
      Math.floor(8192 / Math.max(1, selected.length + suggested.length)),
    );
    // A long list of manual picks must not shrink automatic matches below a useful excerpt.
    const automaticLimit = Math.max(600, noteLimit);
    const top = ranked[0]?.hit.score ?? 1;
    const links = new Set([guidance, memory].flatMap((entry) => entry?.links.map(linkKey) ?? []));
    const order = (relevance?: ReadonlyMap<string, number>) =>
      mapOrder(offered, incoming, role ? { id: role, links } : undefined, relevance);
    const map = compactMap(
      order(new Map(ranked.map(({ entry, hit }) => [entry.note.id, hit.score / top]))).filter(
        included,
      ),
      state.budget,
    );
    // The prompt only orders a map that is due anyway. Its key follows the notes, so a session that
    // already has one is not sent another until they change.
    const stable = compactMap(order(), state.budget);
    return {
      map: map.lines.join("\n"),
      mapTokens: map.mapTokens,
      mapKey: Scope.hash(stable.lines.toSorted().join("\n")),
      pins: [
        ...pinned.map((entry) => excerpt(entry, pinLimit)),
        ...standing.map((entry) => excerpt(entry, ROLE_MEMORY_LIMIT)),
      ],
      matches: [
        ...selected.map((entry) => {
          const match = found.get(entry.note.id);
          return match
            ? section(match, noteLimit)
            : {
                note: entry.note,
                revision: entry.revision,
                ...Search.excerptOpening(entry.text, noteLimit),
              };
        }),
        ...suggested.map((match) => section(match, automaticLimit)),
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
