import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesignPromptComposer from "../src/design/DesignPromptComposer.ts";
import * as DesignSandbox from "../src/design/DesignSandbox.ts";

const unused = () => Effect.die("This test has no design.");

/** A store that fails the test on every call the caller does not answer. */
export const makeLayer = (
  answers: Partial<DesignSandbox.DesignSandbox["Service"]> &
    Partial<DesignPromptComposer.DesignPromptComposer["Service"]>,
) => {
  const { forRun = unused, ...sandbox } = answers;
  return Layer.merge(
    Layer.succeed(DesignSandbox.DesignSandbox, {
      state: unused,
      snapshotIndex: unused,
      changes: () => Stream.die("This test has no design."),
      inspect: unused,
      read: unused,
      write: unused,
      replace: unused,
      edit: unused,
      saveSnapshot: unused,
      setSnapshotPictures: unused,
      setReference: unused,
      saveToRepo: unused,
      isSavedCopy: () => Effect.succeed(false),
      requestOpen: unused,
      remove: () => Effect.void,
      sweep: Effect.void,
      ...sandbox,
    }),
    Layer.succeed(DesignPromptComposer.DesignPromptComposer, { forRun }),
  );
};

/** For runtimes whose threads never design. */
export const layerUnused = makeLayer({});
