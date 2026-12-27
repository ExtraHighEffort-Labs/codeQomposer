import { PreviewVersionError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PreviewVersions from "./PreviewVersions.ts";

const missing = Effect.fail(
  new PreviewVersionError({ reason: "not-found", detail: "No saved version." }),
);

const empty: PreviewVersions.PreviewVersions["Service"] = {
  agentTarget: () => missing,
  saveForAgent: () => missing,
  list: () => Effect.succeed({ versions: [] }),
  read: () => missing,
  save: () => missing,
  saveDesign: () => missing,
  removeDesign: () => Effect.void,
  keep: () => missing,
  hold: () => Effect.void,
  sweep: Effect.succeed({ bytes: 0, maxBytes: 0, maxPerThread: 1 }),
};

/** A store without saved versions. */
export const layerEmpty = (overrides: Partial<PreviewVersions.PreviewVersions["Service"]> = {}) =>
  Layer.succeed(PreviewVersions.PreviewVersions, { ...empty, ...overrides });
