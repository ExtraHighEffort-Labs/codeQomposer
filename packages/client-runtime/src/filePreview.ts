import type { EditorChange, TextDocument } from "@pierre/diffs/edit";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";
import { translatableError } from "./errors/translatable.ts";
import {
  decodeFilePreviewText,
  FILE_TEXT_PREVIEW_MAX_BYTES,
  isFilePreviewDecodeError,
} from "@t3tools/shared/filePreview";

// Pierre normalizes the document and its undo records. Only separators removed by an edit
// need extra history, keyed by the document version that undo restores.
export function createFileEditReader(original: string, baseline: string) {
  const removed = new Map<number, string[][]>();
  let version = -1;
  return (
    previous: string,
    contents: string,
    changes: readonly EditorChange[],
    document: Pick<TextDocument, "version" | "history" | "eol">,
  ) => {
    if (original === baseline) return contents;
    const undoing = document.version < version;
    version = document.version;
    const restored = removed.get(version);
    removed.delete(version);
    const endings = previous.match(/\r\n?|\n/g) ?? [];
    const deleted: string[][] = [];
    const next: string[] = [];
    let cursor = 0;
    for (const { range, text } of changes) {
      if (range.start.line === range.end.line && !text.includes("\n")) continue;
      while (cursor < range.start.line) next.push(endings[cursor++]!);
      const replaced = endings.slice(range.start.line, range.end.line);
      const reuse = restored?.[deleted.length] ?? replaced;
      deleted.push(replaced);
      const count = text.match(/\n/g)?.length ?? 0;
      for (let index = 0; index < count; index++) {
        next.push(reuse[index] ?? document.eol);
      }
      cursor = range.end.line;
    }
    if (!undoing && deleted.some((lines) => lines.length > 0)) {
      const { undoStack } = document.history;
      const entry = undoStack.at(-1);
      if (entry) {
        removed.set(entry.versionBefore, deleted);
        for (const key of removed.keys()) {
          if (key < undoStack[0]!.versionBefore) removed.delete(key);
        }
      }
    }
    if (contents === baseline) return original;
    let line = 0;
    return contents.replace(/\r\n?|\n/g, (eol) => next[line++] ?? endings[cursor++] ?? eol);
  };
}

export function filePreviewResponseSize(
  response: Pick<Response, "ok" | "status" | "headers">,
): number | undefined {
  if (!response.ok) return undefined;
  const encoding = response.headers.get("content-encoding");
  if (encoding && encoding.toLowerCase() !== "identity") return undefined;
  const value =
    response.status === 206
      ? response.headers.get("content-range")?.split("/").at(-1)
      : response.headers.get("content-length");
  const bytes = Number(value);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

export async function readFilePreviewSize(
  src: string,
  signal: AbortSignal,
  request: (
    src: string,
    options: { method: "HEAD"; signal: AbortSignal },
  ) => Promise<Pick<Response, "ok" | "status" | "headers">> = fetch,
): Promise<number | undefined> {
  try {
    return filePreviewResponseSize(await request(src, { method: "HEAD", signal }));
  } catch {
    return undefined;
  }
}

const RETRY_DELAY_MS = 2_000;

const refusals = new WeakSet<Error>();

/**
 * Marks `error` when the host refused the file, so `downloadWithRetry` asks again only at a new
 * address. A 5xx is not that: a tunnel answers with one while its host is away.
 */
export function downloadError<E extends Error>(
  response: { readonly status?: number | undefined },
  error: E,
): E {
  const { status = 0 } = response;
  if (status >= 400 && status < 500) refusals.add(error);
  return error;
}

/**
 * Runs `download` once more when it fails, after a wait: at once, the connection is still down.
 * The second try gets a new address, or null when an app that is connecting cannot get one in time.
 */
export async function downloadWithRetry<T>(
  download: (newUrl: string | null, isRetry: boolean) => Promise<T>,
  options: {
    readonly signal: AbortSignal;
    readonly canRetry?: (cause: unknown) => boolean;
    readonly refresh?: () => Promise<string | null>;
  },
): Promise<T> {
  const { signal, canRetry = () => true, refresh } = options;
  let refusal: Error | null = null;
  try {
    return await download(null, false);
  } catch (cause) {
    if (signal.aborted || isFilePreviewDecodeError(cause) || !canRetry(cause)) throw cause;
    if (cause instanceof Error && refusals.has(cause)) refusal = cause;
    if (refusal !== null && refresh === undefined) throw refusal;
  }
  const newUrl = await Effect.runPromise(
    Effect.promise(async () => refresh?.().catch(() => null) ?? null).pipe(
      Effect.timeoutOrElse({ duration: RETRY_DELAY_MS, orElse: () => Effect.succeed(null) }),
      Effect.delay(RETRY_DELAY_MS),
    ),
    { signal },
  );
  if (refusal !== null && newUrl === null) throw refusal;
  return download(newUrl, true);
}

/** Consume only a bounded prefix, even when a host ignores the requested HTTP range. */
export async function readFilePreviewResponse(
  response: Pick<Response, "ok" | "body"> & Partial<Pick<Response, "status">>,
  signal: AbortSignal,
  sizeBytes = 0,
) {
  if (!response.ok) {
    // A streamed error body holds the connection open until GC otherwise.
    void response.body?.cancel().catch(() => undefined);
    throw downloadError(
      response,
      translatableError(msg("The file could not be loaded. Reconnect and try again.")),
    );
  }
  if (signal.aborted) throw translatableError(msg("Preview cancelled."));
  const limit = FILE_TEXT_PREVIEW_MAX_BYTES + 1;
  const reader = response.body?.getReader();
  if (!reader)
    throw translatableError(msg("Streaming file previews are unavailable in this runtime."));
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < limit) {
      if (signal.aborted) throw translatableError(msg("Preview cancelled."));
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value.subarray(0, limit - length);
      chunks.push(chunk);
      length += chunk.length;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel();
  }
  if (signal.aborted) throw translatableError(msg("Preview cancelled."));
  // React Native ends the body of a dropped connection without an error.
  if (length < Math.min(sizeBytes, limit))
    throw translatableError(msg("The file could not be loaded. Reconnect and try again."));
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return decodeFilePreviewText(bytes);
}
