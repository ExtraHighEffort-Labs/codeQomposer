import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as Sse from "effect/encoding/Sse";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
// Validate the wire shape without inserting annotation defaults or stripping extensions.
const isListResult = Schema.is(Schema.toEncoded(McpSchema.ListToolsResult));

class InvalidCatalog {
  readonly _tag = "InvalidCatalog";
}

interface DesignCatalog {
  readonly body: object;
  readonly names: ReadonlySet<string>;
  readonly declaredNames: ReadonlySet<string>;
  readonly nextCursor?: string;
}

function filterCatalog(message: unknown, id: string | number): DesignCatalog | undefined {
  if (
    !Predicate.isObject(message) ||
    message.jsonrpc !== "2.0" ||
    message.id !== id ||
    "method" in message ||
    "error" in message ||
    !isListResult(message.result)
  ) {
    return undefined;
  }

  const { tools, nextCursor } = message.result;
  const declaredNames = new Set<string>();
  const names = new Set<string>();
  const visible = [];
  for (const tool of tools) {
    if (!tool.name || tool.name.trim() !== tool.name || declaredNames.has(tool.name))
      return undefined;
    declaredNames.add(tool.name);
    if (tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true) {
      names.add(tool.name);
      visible.push(tool);
    }
  }
  return {
    body: { ...message, result: { ...message.result, tools: visible } },
    names,
    declaredNames,
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

export const readDesignCatalog = Effect.fn("McpGateway.readDesignCatalog")(
  function* (response: HttpClientResponse.HttpClientResponse, id: string | number) {
    const type = response.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    if (response.status !== 200 || (type !== "application/json" && type !== "text/event-stream")) {
      return undefined;
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    const decode = (chunk?: Uint8Array) =>
      Effect.try({
        try: () => decoder.decode(chunk, { stream: chunk !== undefined }),
        catch: () => new InvalidCatalog(),
      });
    let remaining = MAX_CATALOG_BYTES;
    const text = response.stream.pipe(
      Stream.mapEffect((chunk) => {
        remaining -= chunk.byteLength;
        return remaining < 0 ? Effect.fail(new InvalidCatalog()) : decode(chunk);
      }),
    );
    if (type === "application/json") {
      const body = yield* Stream.mkString(text);
      const end = yield* decode();
      return filterCatalog(Option.getOrUndefined(decodeJson(body + end)), id);
    }

    let message: unknown;
    const parser = Sse.makeParser((event) => {
      if (event._tag !== "Event" || event.event !== "message" || !event.data) return;
      const value = Option.getOrUndefined(decodeJson(event.data));
      if (Predicate.isObject(value) && value.id !== id) return;
      message = value ?? null;
      parser.reset();
    });
    yield* Stream.runForEachWhile(text, (chunk) => {
      const error = parser.feed(chunk);
      return error ? Effect.fail(error) : Effect.succeed(message === undefined);
    });
    return filterCatalog(message, id);
  },
  Effect.timeout("15 seconds"),
  Effect.orElseSucceed(() => undefined),
);
