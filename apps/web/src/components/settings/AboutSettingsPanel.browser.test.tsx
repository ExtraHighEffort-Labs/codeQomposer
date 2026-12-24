import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { DESKTOP_DOWNLOAD_URL } from "../../branding";

const primaryEnvironmentId = EnvironmentId.make("this-computer");

vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => primaryEnvironmentId,
}));
vi.mock(import("../../state/managedPolicy"), async (original) => ({
  ...(await original()),
  usePrimaryManagedPolicy: () => undefined,
}));
vi.mock("./BetaSupport", () => ({ BetaSupport: () => <section id="support" /> }));
vi.mock("./SettingsScopeBar", () => ({ SettingsScopeBar: () => null }));

import { AboutSettingsPanel } from "./SettingsPanels";

const renderPage = () => render(<AboutSettingsPanel />, { router: "/settings/about" });
const ids = (root: HTMLElement) => [...root.querySelectorAll("[id]")].map((node) => node.id);

it("opens a bookmarked section again after it was folded and its hash was cleared", async () => {
  await using screen = await renderPage();
  const privacy = screen.getByRole("button", { name: "Privacy and data" });
  for (let pass = 0; pass < 2; pass++) {
    await act(() => screen.router!.navigate({ to: "/settings/about", hash: "privacy-policy" }));
    await expect.element(privacy).toHaveAttribute("aria-expanded", "true");
    await expect.element(privacy).toHaveFocus();
    await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe(""));
    await privacy.click();
    await expect.element(privacy).toHaveAttribute("aria-expanded", "false");
  }
});

it("keeps release history on About and opens update controls in General", async () => {
  await using screen = await renderPage();
  const history = screen.getByRole("button", { name: "Release history" });
  await expect.element(history).toHaveAttribute("aria-expanded", "false");
  await history.click();
  await expect.element(history).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Workspace handoff", { exact: true })).toBeVisible();
  const updates = screen.getByRole("link", { name: "Update preferences" }).element();
  expect(updates.getAttribute("href")).toBe("/settings/general#app-updates");
  const releases = screen.getByRole("link", { name: "Releases" }).element();
  expect(releases.getAttribute("href")).toBe(DESKTOP_DOWNLOAD_URL);
  expect(releases.getAttribute("target")).toBe("_blank");
  expect(ids(screen.container)).not.toContain("update-track");
  expect(ids(screen.container)).not.toContain("cli-command");
});
