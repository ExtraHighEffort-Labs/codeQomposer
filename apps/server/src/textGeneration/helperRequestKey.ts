// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous hash of a plain request key
import * as NodeCrypto from "node:crypto";

/** JSON with object keys sorted at every level, so equal inputs always produce equal text. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    nested !== null && typeof nested === "object" && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : nested,
  );
}

/**
 * Identity of one helper request for in-flight deduplication: the operation plus a hash of its
 * whole input, which already carries the working directory, project and selected model.
 */
export function helperRequestKey(operation: string, input: unknown): string {
  return `${operation}:${NodeCrypto.createHash("sha256")
    .update(stableJson(input) ?? "")
    .digest("hex")}`;
}
