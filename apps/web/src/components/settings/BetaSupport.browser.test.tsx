import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { BetaSupport } from "./BetaSupport";

const state = vi.hoisted(() => ({ providers: undefined as unknown }));

vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    primaryServerConfigAtom: Atom.make({ environment: { platform: { os: "windows" } } }),
    serverEnvironment: { providersValueAtom: () => state.providers },
  };
});
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
  SettingsRow: ({ control, children }: { control?: ReactNode; children?: ReactNode }) => (
    <div>
      {control}
      {children}
    </div>
  ),
}));

const environmentId = EnvironmentId.make("support");
const agent = (instanceId: string, fields: object) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: instanceId,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  ...fields,
});

it("says where each agent stands and links the ones that need something", async () => {
  state.providers = Atom.make([
    agent("claudeAgent", {}),
    agent("codex", { installed: false }),
    agent("openCode", { enabled: false }),
  ]);
  await using screen = await render(<BetaSupport environmentId={environmentId} />);

  await expect.element(screen.getByText("Ready", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Its CLI was not found. Check the executable path."))
    .toBeVisible();
  await expect.element(screen.getByText(/^1 agent is turned off/)).toBeVisible();
  const setUp = screen.getByRole("link", { name: "Set up Codex" });
  expect(setUp.element().getAttribute("href")).toContain("instanceId=codex");
  expect(screen.getByRole("link", { name: "Set up Claude" }).query()).toBeNull();
  const details = screen.getByRole("link", { name: "All setup options" });
  expect(details.element().getAttribute("href")).toContain("/welcome#details");
});

it("shows the diagnostic file before it can be saved, under its own name", async () => {
  state.providers = Atom.make([agent("codex", { displayName: "Private account name" })]);
  await using screen = await render(<BetaSupport environmentId={environmentId} />);
  const open = screen.getByRole("button", { name: "Preview diagnostic file" });
  expect(screen.getByRole("link", { name: "Save diagnostic file" }).query()).toBeNull();

  await open.click();
  const save = screen.getByRole("link", { name: "Save diagnostic file" }).element();
  expect(save.getAttribute("download")).toBe("codeQomposer-diagnostics.json");
  const [, body] = save.getAttribute("href")!.split(",");
  const saved = decodeURIComponent(body!);
  expect(screen.getByRole("region", { name: "Diagnostic file" }).element().textContent).toBe(saved);
  expect(JSON.parse(saved)).toMatchObject({
    format: 1,
    application: "codeQomposer",
    agents: [{ agent: "codex", status: "ready" }],
  });
  expect(saved).not.toContain("Private account name");

  await screen.getByRole("button", { name: "Close preview" }).click();
  await expect.element(open).toHaveFocus();
});
