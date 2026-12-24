import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import { branchMismatchBannerItem } from "./ThreadActivityBanners";
import { ComposerBannerStack } from "./ComposerBannerStack";

it("keeps both checkout names readable in a narrow dock without enabling a forbidden restore", async () => {
  const mismatch = {
    threadBranch: "feature/" + "checkout-".repeat(10),
    currentBranch: "fix/" + "search-".repeat(10),
  };
  const item = branchMismatchBannerItem({
    mismatchKey: "checkout",
    mismatch,
    restoreDisabled: true,
    restoring: false,
    onRestore: vi.fn(),
    onDismiss: vi.fn(),
  });
  await using screen = await render(
    <div style={{ width: "18rem" }}>
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          <ComposerBannerStack items={[item]} />
        </ComposerBanner.Column>
      </ComposerBanner.Dock>
    </div>,
  );
  const card = screen.getByRole("status");
  await expect.element(card).toBeVisible();
  await expect.element(card.getByText(mismatch.threadBranch, { exact: true })).toBeVisible();
  await expect.element(card.getByText(mismatch.currentBranch, { exact: true })).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Restore branch" })).toBeDisabled();
  await expect
    .element(card.getByRole("button", { name: "Stay on " + mismatch.currentBranch }))
    .toBeEnabled();
  await vi.waitFor(() =>
    expect(card.element().scrollWidth).toBeLessThanOrEqual(card.element().clientWidth),
  );
});
