import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import { readDesignCatalog } from "./designMcpCatalog.ts";

const response = (body: Response) =>
  HttpClientResponse.fromWeb(HttpClientRequest.post("https://example.test/mcp"), body);

const read = {
  name: "reference",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true, extension: "keep" },
  _meta: { view: "grid" },
};
const page = { jsonrpc: "2.0", id: 7, result: { tools: [read] } };

it.effect("retains the wire schema and pagination only for unambiguous read-only tools", () =>
  Effect.gen(function* () {
    const result = {
      nextCursor: "page-2",
      _meta: { version: "v1" },
      tools: [
        read,
        { name: "search", inputSchema: { type: "object" } },
        { ...read, name: "conflict", annotations: { readOnlyHint: true, destructiveHint: true } },
        { ...read, name: "write", annotations: { readOnlyHint: false, destructiveHint: false } },
      ],
    };
    const catalog = yield* readDesignCatalog(response(Response.json({ ...page, result })), 7);
    assert.deepStrictEqual(catalog?.body, { ...page, result: { ...result, tools: [read] } });
    assert.deepStrictEqual(catalog?.names, new Set(["reference"]));
    assert.deepStrictEqual(catalog?.declaredNames, new Set(result.tools.map((tool) => tool.name)));
    assert.strictEqual(catalog?.nextCursor, "page-2");
  }),
);

it.effect("rejects ambiguous, malformed or mismatched list responses", () =>
  Effect.gen(function* () {
    for (const invalid of [
      { ...page, id: "7" },
      { ...page, error: { code: -1, message: "failed" } },
      { ...page, result: { tools: [read, { ...read, annotations: {} }] } },
      { ...page, result: { tools: [{ ...read, annotations: { readOnlyHint: "true" } }] } },
      { ...page, result: { tools: [read], nextCursor: 3 } },
    ]) {
      assert.isUndefined(yield* readDesignCatalog(response(Response.json(invalid)), 7));
    }
  }),
);

it.effect("stops an open SSE stream at the matching message across chunks", () =>
  Effect.gen(function* () {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of [
          'retry: 5000\n\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
          'event: ping\ndata: {"jsonrpc":"2.0","id":7,"result":{"tools":[]}}\n\n',
          'data: {"jsonrpc":"2.0","id":"7","result":{"tools":[]}}\n\n',
          "event: message\r\nda",
          `ta: ${JSON.stringify(page)}\r\n\r\ndata: invalid\n\n`,
        ]) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const headers = { "content-type": "text/event-stream; charset=utf-8" };
    const catalog = yield* readDesignCatalog(response(new Response(stream, { headers })), 7);
    assert.deepStrictEqual(catalog?.body, page);
    assert.isTrue(cancelled);
  }),
);

it.effect("counts all stream bytes, including comments before a valid response", () =>
  Effect.gen(function* () {
    const headers = { "content-type": "text/event-stream", "content-length": "100" };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const comment = new TextEncoder().encode(`:${" ".repeat(1024 * 1024)}\n\n`);
        for (let i = 0; i < 8; i++) controller.enqueue(comment);
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(page)}\n\n`));
        controller.close();
      },
    });
    assert.isUndefined(yield* readDesignCatalog(response(new Response(stream, { headers })), 7));
  }),
);

it.effect("bounds the entire response even when no complete message arrives", () =>
  Effect.gen(function* () {
    const headers = { "content-type": "text/event-stream" };
    const stream = new ReadableStream<Uint8Array>();
    const pending = yield* readDesignCatalog(response(new Response(stream, { headers })), 7).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust("16 seconds");
    assert.isUndefined(yield* Fiber.join(pending));
  }),
);
