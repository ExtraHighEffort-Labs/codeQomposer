import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ThreadWorkService } from "../../ThreadWorkService.ts";
import { readCaller } from "../../threadAccess.ts";
import type { Publication, Read } from "./inputs.ts";
import { ThreadWorkToolkit } from "./tools.ts";

const publish = Effect.fn("work.publish")(function* (input: Publication) {
  const work = yield* ThreadWorkService;
  return yield* work.publish(yield* readCaller(), input);
});
const read = Effect.fn("work.read")(function* (kind: "artifact", input: typeof Read.Type) {
  const work = yield* ThreadWorkService;
  return yield* work.read(yield* readCaller(), kind, input);
});

const handlers = {
  create_artifact: McpToolAccess.actsAsCaller((data) => publish({ kind: "artifact", data })),
  update_artifact: McpToolAccess.actsAsCaller((data) =>
    publish({ kind: "artifact", data, edit: data }),
  ),
  read_artifact: McpToolAccess.readsAsCaller((input) => read("artifact", input)),
  request_review: McpToolAccess.actsAsCaller((data) => publish({ kind: "review_request", data })),
  submit_review: McpToolAccess.actsAsCaller((data) => publish({ kind: "review", data })),
  update_progress: McpToolAccess.actsAsCaller((data) => publish({ kind: "progress", data })),
  report_blocker: McpToolAccess.actsAsCaller((data) => publish({ kind: "blocker", data })),
} satisfies McpToolAccess.Handlers<typeof ThreadWorkToolkit.tools>;

export const layer = McpToolAccess.toLayer(ThreadWorkToolkit, handlers);
