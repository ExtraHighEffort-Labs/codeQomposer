import { describe, expect, it } from "vite-plus/test";

import { resolveComposerSendKind } from "./ComposerPrimaryActions.logic";

const idle = {
  resume: false,
  editingQueued: false,
  compactsFirst: false,
  running: false,
  queuing: false,
  modelCount: null,
} as const;

describe("resolveComposerSendKind", () => {
  it.each([
    ["send", {}],
    ["models", { modelCount: 1 }],
    ["models", { modelCount: 2 }],
    ["models", { modelCount: 4 }],
    ["steer", { running: true }],
    ["queue", { running: true, queuing: true }],
    ["compact", { compactsFirst: true }],
    // Saving a queued message is never presented as a send, whatever else applies.
    ["edit", { editingQueued: true, running: true, compactsFirst: true, modelCount: 2 }],
    ["resume", { resume: true, editingQueued: true }],
  ] as const)("chooses %s", (kind, overrides) => {
    expect(resolveComposerSendKind({ ...idle, ...overrides })).toBe(kind);
  });
});
