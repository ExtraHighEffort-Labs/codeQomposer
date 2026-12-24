import * as Layer from "effect/Layer";

import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as NativeChildWorkQuery from "./NativeChildWorkQuery.ts";

/**
 * The queries the server answers over the orchestration runtime. They are built on it, so what the
 * runtime records, such as the folder snapshots, is what they read. The server composes with this,
 * and so does the test of that wiring.
 */
export const withApplicationQueries = <A, E, R, B, E2, R2>(
  runtime: Layer.Layer<A, E, R>,
  checkpointStore: Layer.Layer<B, E2, R2>,
) =>
  Layer.merge(CheckpointDiffQuery.layer, NativeChildWorkQuery.layer).pipe(
    Layer.provideMerge(checkpointStore),
    Layer.provideMerge(runtime),
  );
