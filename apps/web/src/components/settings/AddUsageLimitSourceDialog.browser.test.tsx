import { EnvironmentId } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const updateSettings = vi.hoisted(() => vi.fn());

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => updateSettings) as never,
}));
vi.mock(import("./SecretSourceInput"), async (original) => ({
  ...(await original()),
  useSecretSources: () => [],
}));

import { AddUsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";

describe("AddUsageLimitSourceDialog", () => {
  it("asks for a key that was cleared, not for one nobody has reached yet", async () => {
    await using _screen = await render(
      <AddUsageLimitSourceDialog
        open
        onOpenChange={vi.fn()}
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        sources={{}}
      />,
    );
    const key = page.getByLabelText("Management key");
    const url = page.getByLabelText("Hub URL");

    await userEvent.click(key);
    await userEvent.type(url, "https://hub.example.ts.net:8318");
    await expect.element(key).not.toHaveAttribute("aria-invalid", "true");
    expect(page.getByRole("alert").query()).toBeNull();

    await userEvent.fill(key, "secret-key");
    await userEvent.clear(key);
    await userEvent.click(url);
    await expect.element(page.getByRole("alert")).toBeVisible();
  });
});
