import "~/index.css";

import type { BrowserImportSource } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { BrowserImportWizard } from "./BrowserImportWizard";

const source = {
  id: "chrome",
  name: "Chrome",
  profiles: [
    { directory: "Default", name: "Personal", cookieCount: 1200 },
    { directory: "Profile 1", name: "Work", cookieCount: 40 },
  ],
} as unknown as BrowserImportSource;

it("imports the chosen browser profile into the chosen profile", async () => {
  const onImport = vi.fn(() => new Promise<never>(() => {}));
  await using _screen = await render(
    <BrowserImportWizard
      source={source}
      destinationEnvironmentName="Desk"
      targetProfiles={[{ id: "team", name: "Team" }]}
      canCreateProfile
      onImport={onImport}
      onRefreshSource={async () => source}
      onOpenFullDiskAccessSettings={() => {}}
      onClose={() => {}}
    />,
  );

  const from = page.getByRole("radiogroup", { name: "From" });
  await expect.element(from.getByRole("radio", { name: /Personal/ })).toBeChecked();
  await userEvent.click(from.getByText("Work"));
  await userEvent.click(page.getByRole("radiogroup", { name: "Into" }).getByText("Team"));
  await userEvent.click(page.getByRole("button", { name: "Import" }));

  expect(onImport).toHaveBeenCalledExactlyOnceWith({
    sourceProfileDirectory: "Profile 1",
    target: expect.objectContaining({ kind: "existing", profileId: "team" }),
  });
});
