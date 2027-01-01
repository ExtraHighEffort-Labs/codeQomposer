// oxlint-disable effecttsgo/node-builtin-import -- Canonical native paths, lstat and opened-file identity checks guard both reads and writes.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEFAULT_KNOWLEDGE_PROJECT,
  internalKnowledgeEnabled,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  KNOWLEDGE_MAX_NOTE_BYTES,
  knowledgeRoleMemoryNoteId,
  knowledgeRoleNoteId,
  type KnowledgeMapping,
  type KnowledgeNote,
  type KnowledgePolicy,
  type KnowledgeRoot,
  type ProjectId,
  type ServerSettings,
  validKnowledgeSegment as validSegment,
} from "@t3tools/contracts";

export { KNOWLEDGE_MAX_NOTE_BYTES, validSegment };

/** Notes kept in another editor can be longer, so indexing and reading them allow more. */
export const KNOWLEDGE_MAX_READ_BYTES = 2 * 1024 * 1024;
export const ROLES_FOLDER = "roles";

/** Folder case is ignored because Windows ignores it too. */
export function inInternalFolder(noteId: string, name: string) {
  const [root, folder, ...rest] = noteId.split("/");
  return root === KNOWLEDGE_INTERNAL_ROOT_ID && folder?.toLowerCase() === name && rest.length > 0;
}

interface RoleOwner {
  readonly id: string;
  /** Null when the saved card is damaged. */
  readonly name: string | null;
  readonly archived: boolean;
}

export function roleNotes(roles: readonly RoleOwner[], platform: NodeJS.Platform) {
  const guidance = new Map(roles.map(({ id }) => [knowledgeRoleNoteId(id), id]));
  const memories = new Map(roles.map(({ id }) => [knowledgeRoleMemoryNoteId(id), id]));
  const byId = new Map(roles.map((role) => [role.id, role]));
  const insensitive = platform === "win32" || platform === "darwin";
  const name = (id: string) =>
    insensitive && id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/") ? id.toLowerCase() : id;
  return {
    key: JSON.stringify(roles.map(({ id, name }) => [id, name])),
    has: (id: string) => guidance.has(name(id)),
    /** The role whose working memory this note is. */
    memoryOf: (id: string) => memories.get(name(id)),
    /** The role whose instructions or memory this note is. */
    ownerOf: (id: string) => guidance.get(name(id)) ?? memories.get(name(id)),
    nameOf: (id: string) => byId.get(id)?.name ?? undefined,
    isArchived: (id: string) => byId.get(id)?.archived === true,
  };
}
export type RoleNotes = ReturnType<typeof roleNotes>;

/** An agent reads only its own role's instructions and memory. A person's request names no reader. */
export interface AgentReader {
  readonly roleId: string | null;
}
export const canRead = (reader: AgentReader | undefined, roleOwner: string | undefined) =>
  !reader || roleOwner === undefined || roleOwner === reader.roleId;

/** These reach a chat only as its own role's standing context, never by a pin, link or pick. */
export const isRoleNote = ({
  roleGuidance,
  roleMemory,
}: Pick<KnowledgeNote, "roleGuidance" | "roleMemory">) =>
  roleGuidance === true || roleMemory !== undefined;

export interface ReceiptScopes {
  readonly indexed: ReadonlyMap<string, string>;
  readonly roleNotes: RoleNotes;
}

const roleFile = (file: string) => (validSegment(file) ? ROLES_FOLDER + "/" + file : undefined);

/** Where a role's guidance lives in the built-in vault, unless the role ID cannot name a file. */
export const roleNoteName = (roleId: string) => roleFile(roleId + ".md");
export const roleMemoryName = (roleId: string) => roleFile(roleId + ".memory.md");

// Normalize editor line endings and the trailing newline before checking Role Card limits.
export const roleNoteText = (content: string) => content.replace(/\r\n?/g, "\n").trim();

/** Memory as a role reads it, without the comments that mark the automatic part. */
export const roleMemoryText = (content: string) =>
  roleNoteText(content)
    .replace(/^[ \t]*<!-- \/?cq:auto-memory -->[ \t]*(?:\n|$)/gm, "")
    .trim();

export type ResolveInput = { readonly projectId: ProjectId } & (
  | { readonly mode: "read" | "write" | "create" | "recover"; readonly noteId: string }
  | { readonly mode: "capture"; readonly filename: string; readonly internal?: boolean }
);

export interface Target {
  readonly path: string;
  readonly noteId: string;
  readonly policy: KnowledgePolicy;
  readonly pinned: boolean;
  readonly scopeKey: string;
  readonly roleGuidance?: true;
  readonly roleMemory?: string;
  readonly roleName?: string;
  /** The role whose instructions or memory this is. */
  readonly roleOwner?: string;
}

export interface Mapping {
  readonly root: string;
  readonly path: string;
  readonly prefix: string;
  readonly identity: string;
  readonly config: KnowledgeMapping;
}

function outside(parent: string, path: string) {
  const relative = NodePath.relative(parent, path);
  return (
    NodePath.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + NodePath.sep)
  );
}

export function isExternalVault(stateDir: string, path: string) {
  return NodePath.isAbsolute(path) && outside(stateDir, path) && outside(path, stateDir);
}

export function settingsFor(settings: ServerSettings, projectId: ProjectId, stateDir: string) {
  const stored = Object.hasOwn(settings.projectSettingsOverrides, projectId)
    ? settings.projectSettingsOverrides[projectId]?.knowledge
    : undefined;
  const mappings = (stored?.mappings ?? []).filter((m) => m.rootId !== KNOWLEDGE_INTERNAL_ROOT_ID);
  const ids = new Set(mappings.map((mapping) => mapping.rootId));
  const roots =
    settings.knowledgeRoots?.filter(
      (root) => ids.has(root.id) && isExternalVault(stateDir, root.path),
    ) ?? [];
  if (internalKnowledgeEnabled(stored)) {
    mappings.push({ rootId: KNOWLEDGE_INTERNAL_ROOT_ID, folder: ".", writable: true });
    roots.push({
      id: KNOWLEDGE_INTERNAL_ROOT_ID,
      name: "Project notes",
      path: internalPath(stateDir, projectId),
    });
  }
  if (!mappings.length) return undefined;
  const project = { ...(stored ?? DEFAULT_KNOWLEDGE_PROJECT), mappings };
  return { project, roots, key: JSON.stringify([project, roots]) };
}

export type Config = NonNullable<ReturnType<typeof settingsFor>>;

function requireValid(valid: boolean): asserts valid {
  if (!valid) throw new Error("Invalid knowledge path.");
}

function rootPath(root: KnowledgeRoot) {
  const raw = root.path;
  requireValid(NodePath.isAbsolute(raw) && !/^[/\\]{2}/.test(raw));
  if (NodePath.sep === "/") requireValid(!raw.includes("\\") && !raw.startsWith("/dev/"));
  const { root: volume } = NodePath.parse(raw);
  if (NodePath.sep === "\\") requireValid(/^[a-z]:[/\\]$/i.test(volume));
  const segments = raw.slice(volume.length).split(/[/\\]/);
  if (segments.at(-1) === "") segments.pop();
  requireValid(segments.length > 0 && segments.every(validSegment));
  const path = NodePath.join(volume, ...segments);
  const home = NodeOS.homedir();
  requireValid(path !== NodeOS.tmpdir());
  const fromRoot = NodePath.relative(path, home);
  requireValid(
    NodePath.isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + NodePath.sep),
  );
  requireValid(
    !/^(?:windows|program files(?: \(x86\))?|programdata|\$recycle\.bin|system volume information|devpts|proc|sys|etc|bin|boot|sbin|usr|root|system|library)$/i.test(
      segments[0]!,
    ),
  );
  requireValid(
    !/^(?:users|home|dev|var|tmp|opt|volumes|mnt|media)$/i.test(segments[0]!) ||
      segments.length > 1,
  );
  requireValid(!/^(?:users|home)$/i.test(segments[0]!) || segments.length > 2);
  requireValid(
    !segments.some((segment) => /^appdata$/i.test(segment)) ||
      path.startsWith(NodeOS.tmpdir() + NodePath.sep),
  );
  return path;
}

async function directory(path: string) {
  const stat = await NodeFSP.lstat(path, { bigint: true });
  requireValid(stat.isDirectory() && (await NodeFSP.realpath(path)) === path);
  return String(stat.dev) + ":" + String(stat.ino);
}

export function internalPath(stateDir: string, projectId: ProjectId) {
  return NodePath.join(stateDir, "knowledge-vaults", hash(projectId));
}

async function ensureInternal(path: string) {
  for (const folder of [NodePath.dirname(path), path]) {
    await NodeFSP.mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await directory(folder);
  }
  return path;
}

export async function internalDirectory(stateDir: string, projectId: ProjectId) {
  return ensureInternal(internalPath(await NodeFSP.realpath(stateDir), projectId));
}

async function resolveMapping(
  roots: readonly KnowledgeRoot[],
  config: KnowledgeMapping,
): Promise<Mapping> {
  const candidates = roots.filter((root) => root.id === config.rootId);
  requireValid(candidates.length === 1 && validSegment(config.rootId));
  const managed = config.rootId === KNOWLEDGE_INTERNAL_ROOT_ID;
  const root = managed ? await ensureInternal(candidates[0]!.path) : rootPath(candidates[0]!);
  const folder = config.folder === "." ? [] : config.folder.split("/");
  requireValid(folder.every(validSegment));
  // Check ancestors too. A junction can lead out of the vault and another can point back.
  let path = NodePath.parse(root).root;
  for (const segment of [...root.slice(path.length).split(NodePath.sep), ...folder]) {
    path = NodePath.join(path, segment);
    requireValid((await NodeFSP.lstat(path)).isDirectory());
  }
  const identity = await directory(path);
  requireValid((await NodeFSP.realpath(root)) === root);
  return {
    root,
    path,
    config,
    identity,
    prefix: [config.rootId, ...folder, ""].join("/"),
  };
}

export async function mappingsFor({ project, roots }: Config) {
  const results = await Promise.all(
    project.mappings.map((mapping) => resolveMapping(roots, mapping).catch(() => undefined)),
  );
  return results.filter((mapping) => mapping !== undefined);
}

export function scopeKey(mapping: Mapping) {
  return hash(JSON.stringify([mapping.root, mapping.config.folder, mapping.identity]));
}

export function captureKey(projectId: ProjectId, rootId: string, scope: string) {
  return hash(JSON.stringify([projectId, rootId, scope]));
}

// Different vault IDs can cover the same directory. Walk physical ancestors, deepest first.
function permitsWrite(mappings: readonly Mapping[], ancestors: readonly string[]) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const matches = mappings.filter((mapping) => mapping.identity === ancestors[i]);
    if (matches.length) return matches.every((mapping) => mapping.config.writable);
  }
  return false;
}

export function captureState(projectId: ProjectId, config: Config, mappings: readonly Mapping[]) {
  const first = config.project.mappings.find((entry) => entry.writable);
  const mapping = mappings.find((entry) => entry.config === first);
  if (!mapping || !permitsWrite(mappings, [mapping.identity])) return {};
  const { rootId, folder } = mapping.config;
  return {
    captureTarget: { rootId, folder, scopeKey: captureKey(projectId, rootId, scopeKey(mapping)) },
  };
}

async function existing(path: string, limit: number, links = 1n) {
  const stat = await NodeFSP.lstat(path, { bigint: true });
  requireValid(stat.isFile() && stat.nlink === links && stat.size <= limit);
  requireValid((await NodeFSP.realpath(path)) === path);
  return stat;
}

export async function resolveTarget(config: Config, input: ResolveInput): Promise<Target> {
  const { project, roots } = config;
  const internal =
    input.mode === "capture"
      ? input.internal
      : input.noteId.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/");
  const first = project.mappings.find(
    (entry) => entry.writable && (!internal || entry.rootId === KNOWLEDGE_INTERNAL_ROOT_ID),
  );
  let mapping: Mapping;
  let noteId: string;
  if (input.mode === "capture") {
    if (!first || !validSegment(input.filename)) throw new Error("Invalid capture.");
    mapping = await resolveMapping(roots, first);
    noteId = mapping.prefix + input.filename;
  } else {
    noteId = input.noteId;
    const [id, ...parts] = noteId.split("/");
    requireValid(parts.length > 0 && parts.every(validSegment));
    const relative = parts.join("/");
    const candidates = project.mappings.filter(
      (entry) =>
        entry.rootId === id && (entry.folder === "." || relative.startsWith(entry.folder + "/")),
    );
    // Narrower mappings take precedence. A read-only mapping wins ties.
    candidates.sort(
      (a, b) =>
        (b.folder === "." ? 0 : b.folder.length) - (a.folder === "." ? 0 : a.folder.length) ||
        Number(a.writable) - Number(b.writable),
    );
    const selected = candidates[0];
    if (!selected || (input.mode !== "read" && !selected.writable))
      throw new Error("Unmapped note.");
    mapping = await resolveMapping(roots, selected);
  }
  requireValid(noteId.length <= 2048 && /\.md$/i.test(noteId));
  const names = noteId.slice(mapping.prefix.length).split("/");
  const name = names.pop()!;
  let parent = mapping.path;
  const ancestors = [mapping.identity];
  for (const segment of names) {
    parent = NodePath.join(parent, segment);
    ancestors.push(await directory(parent));
  }
  const path = NodePath.join(parent, name);
  if (input.mode !== "read" && project.mappings.length > 1) {
    const mappings = await mappingsFor(config);
    requireValid(permitsWrite(mappings, ancestors));
  }
  if (input.mode === "capture" || input.mode === "create") {
    requireValid(first === mapping.config && names.length === 0);
    const found = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    requireValid(!found);
  } else {
    await existing(
      path,
      input.mode === "read" ? KNOWLEDGE_MAX_READ_BYTES : KNOWLEDGE_MAX_NOTE_BYTES,
      input.mode === "recover" ? 2n : 1n,
    );
  }
  return {
    path,
    noteId,
    policy: project.policy,
    pinned: project.pins.includes(noteId),
    scopeKey: scopeKey(mapping),
  };
}

export function hash(content: string) {
  return NodeCrypto.createHash("sha256").update(content).digest("hex");
}

/** Reads guidance directly, so index limits or turning off built-in notes cannot drop it. */
export async function readRoleNote(stateDir: string, projectId: ProjectId, name: string) {
  const vault = internalPath(await NodeFSP.realpath(stateDir), projectId);
  const path = NodePath.join(vault, name);
  try {
    for (const folder of [NodePath.dirname(vault), vault, NodePath.dirname(path)])
      await directory(folder);
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface VaultFile {
  readonly path: string;
  readonly id: string;
  readonly size: number;
  readonly modifiedAt: number;
}

/** Every Markdown file in the mapped folders, newest first. */
export async function listFiles(
  mappings: readonly Mapping[],
  watch: (path: string) => void,
  warn: (reason: string) => void,
  signal: AbortSignal,
) {
  const found: { path: string; id: string }[] = [];
  for await (const file of entries(mappings, watch, warn, signal)) found.push(file);
  const files: VaultFile[] = [];
  for (let i = 0; i < found.length && !signal.aborted; i += 64) {
    const stats = await Promise.all(
      found.slice(i, i + 64).map(async ({ path, id }) => {
        const stat = await NodeFSP.lstat(path).catch(() => undefined);
        return stat && { path, id, size: stat.size, modifiedAt: stat.mtimeMs };
      }),
    );
    for (const file of stats) {
      if (!file) continue;
      if (file.size <= KNOWLEDGE_MAX_READ_BYTES) files.push(file);
      else warn("Some knowledge notes could not be indexed.");
    }
  }
  return files.sort((a, b) => b.modifiedAt - a.modifiedAt || (a.id < b.id ? -1 : 1));
}

async function* entries(
  mappings: readonly Mapping[],
  watch: (path: string) => void,
  warn: (reason: string) => void,
  signal: AbortSignal,
) {
  const pending = mappings.map(({ path, prefix }) => ({ path, prefix }));
  const visited = new Set<string>();
  let count = 0;
  for (const { path, prefix } of pending) {
    if (visited.has(prefix)) continue;
    if (visited.size >= 128) {
      warn("The knowledge folder limit was reached.");
      return;
    }
    visited.add(prefix);
    try {
      await directory(path);
      if (signal.aborted) return;
      watch(path);
      const files: { path: string; id: string }[] = [];
      for await (const entry of await NodeFSP.opendir(path)) {
        if (signal.aborted) return;
        if (++count > 12_000) {
          warn("The knowledge scan limit was reached.");
          // A partly listed Swarm folder could hide a newer spec behind an older one.
          if (!inInternalFolder(prefix, "swarm")) yield* files;
          return;
        }
        if (!validSegment(entry.name)) continue;
        const child = NodePath.join(path, entry.name);
        const id = prefix + entry.name;
        if (id.length > 2048) continue;
        if (entry.isDirectory()) pending.push({ path: child, prefix: id + "/" });
        if (entry.isFile() && /\.md$/i.test(entry.name)) files.push({ path: child, id });
      }
      yield* files;
    } catch {
      warn("A knowledge folder could not be read.");
    }
  }
}

export async function readFile(path: string, limit = KNOWLEDGE_MAX_NOTE_BYTES) {
  const before = await existing(path, limit);
  const file = await NodeFSP.open(
    path,
    NodeFSP.constants.O_RDONLY |
      (NodeFSP.constants.O_NOFOLLOW ?? 0) |
      (NodeFSP.constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat({ bigint: true });
    requireValid(
      stat.isFile() && stat.nlink === 1n && stat.ino === before.ino && stat.dev === before.dev,
    );
    requireValid(stat.size <= limit && (await NodeFSP.realpath(path)) === path);
    const data = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    requireValid(
      offset === Number(stat.size) && (await file.stat({ bigint: true })).mtimeNs === stat.mtimeNs,
    );
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      data.subarray(0, offset),
    );
    requireValid(!content.includes("\0"));
    return { content, modifiedAt: Number(stat.mtimeMs) };
  } finally {
    await file.close();
  }
}
