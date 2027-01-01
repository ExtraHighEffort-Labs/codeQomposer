import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type ProjectRole,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { reviewerReadiness, standingReviewer } from "./swarmReviewer.ts";

const role = (name: string, instructions: string, change: Partial<ProjectRole> = {}) => ({
  name,
  slug: name.toLowerCase().replaceAll(" ", "-"),
  instructions,
  archived: false,
  permissionMode: "read-only" as const,
  workspaceMode: "code" as const,
  ...change,
});
const researcher = role("Researcher", "Compare libraries and preview their docs.");
const auditor = role("Night Watch", "Audit finished work for defects.");

it("picks a reviewer by its access and purpose, whatever the project calls it", () => {
  expect(standingReviewer([researcher, auditor])).toBe(auditor);
  const named = role("Adversarial Reviewer", "Assume every change is wrong.");
  expect(standingReviewer([auditor, named])).toBe(named);
  // A role called a reviewer keeps its place with any access. The review itself stays read-only.
  const writer = { ...named, permissionMode: "auto" as const };
  expect(standingReviewer([auditor, writer])).toBe(writer);
  const renamed = { ...writer, name: "Second Pair", slug: "reviewer" };
  expect(standingReviewer([researcher, renamed])).toBe(renamed);
  for (const roles of [
    [],
    [researcher],
    [{ ...named, archived: true }],
    [{ ...auditor, permissionMode: "approval-required" as const }],
    [role("Product & QA", "Test finished work.", { permissionMode: "auto" })],
    [role("Previewer", "Review pages.", { permissionMode: "auto" })],
    [{ ...writer, workspaceMode: "swarm" as const }],
    [{ ...named, workspaceMode: "design" as const }],
  ]) {
    expect(standingReviewer(roles)).toBeUndefined();
  }
});

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project");
const enforced = { available: true, protection: "enforced" } as const;
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  design: enforced,
};
const unchecked = {
  installed: false,
  status: "warning",
  auth: { status: "unknown" },
  design: { available: false, detail: "Not checked yet." },
} as const;

it.each<[string, Partial<ServerProvider>, ReturnType<typeof reviewerReadiness>]>([
  ["ready", {}, "ready"],
  ["not checked yet", unchecked, "checking"],
  ["checked without its sandbox", { design: { available: false } }, "not-read-only"],
  ["only compared afterwards", { design: { ...enforced, protection: "checked" } }, "not-read-only"],
  ["limited to Full access", { supportedRuntimeModes: ["full-access"] }, "not-read-only"],
  ["without Plan mode", { ...unchecked, showInteractionModeToggle: false }, "not-read-only"],
  // Claude reports the same Design support while it is off.
  ["disabled", { enabled: false, status: "disabled" }, "not-ready"],
  ["signed out", { auth: { status: "unauthenticated" } }, "not-ready"],
  ["not installed", { installed: false, status: "error" }, "not-ready"],
])("tells whether an agent that is %s can review", (_, change, expected) => {
  const source = {
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [{ ...provider, ...change }],
  };
  expect(reviewerReadiness(source, projectId, instanceId)).toBe(expected);
});

it("keeps an agent the project turned off from reviewing", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {
      [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
    },
  };
  const source = { settings, providers: [{ ...provider, ...unchecked }] };
  expect(reviewerReadiness(source, projectId, instanceId)).toBe("not-ready");
  expect(reviewerReadiness({ ...source, providers: [] }, projectId, instanceId)).toBe("not-ready");
});
