import type { KnowledgeNote } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { shelfNotes } from "./studioProps.logic";

const note = (id: string, extra: Partial<KnowledgeNote> = {}): KnowledgeNote => ({
  id,
  title: id,
  summary: "",
  links: [],
  modifiedAt: 0,
  pinned: false,
  ...extra,
});

it("never offers a role's private notes to the room", () => {
  const { shared, memories, counts } = shelfNotes(
    [
      note("cq-internal/roles/lead-dev.md", { roleGuidance: true }),
      note("cq-internal/roles/lead-dev.memory.md", { roleMemory: "lead-dev" }),
      note("vault/plan.md"),
      note("cq-internal/swarm/board/spec-v1.md"),
    ],
    [],
  );
  expect(shared.map(({ id }) => id)).toEqual([
    "cq-internal/swarm/board/spec-v1.md",
    "vault/plan.md",
  ]);
  expect(memories.map(({ roleMemory }) => roleMemory)).toEqual(["lead-dev"]);
  expect(counts).toEqual({ designs: 0, specs: 1, memories: 1, notes: 1, total: 3 });
});
