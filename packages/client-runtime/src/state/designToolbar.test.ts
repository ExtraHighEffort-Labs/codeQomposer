import { expect, it } from "vite-plus/test";

import { designBuildStatus, designVersionActions } from "./designToolbar.ts";

type Builds = Parameters<typeof designBuildStatus>[0];
const build = { snapshotId: "d2", running: false, finished: false };
const idle: Builds = { build: null, builtSnapshotId: null, turnPending: false, state: null };

it.each<[string, Partial<Builds>, ReturnType<typeof designBuildStatus>]>([
  ["no build", {}, null],
  ["another version's build", { build: { ...build, snapshotId: "d1", running: true } }, null],
  ["a build under way", { build: { ...build, running: true }, turnPending: true }, "building"],
  ["a build that waits", { build, turnPending: true }, "reference"],
  ["a build that stopped", { build }, null],
  ["a finished build", { build: { ...build, finished: true } }, "built"],
  ["an earlier build", { builtSnapshotId: "d2" }, "built"],
  ["the next build's reference", { state: { referenceSnapshotId: "d2" } }, "reference"],
])("keeps a version from being deleted only while it is used: %s", (_, builds, status) => {
  const buildStatus = designBuildStatus({ ...idle, ...builds }, "d2");
  expect(buildStatus).toBe(status);
  const access = { editable: true, canEdit: true, canDraw: true, buildStatus };
  const saved = { previewVersionId: null };
  expect(designVersionActions(saved, access).delete).toBe(status ? "protected" : "allowed");
  expect(designVersionActions(saved, { ...access, canEdit: false }).delete).toBe(null);
  expect(designVersionActions(saved, { ...access, editable: false })).toEqual({
    rename: false,
    delete: null,
    restore: false,
    draw: false,
  });
});
