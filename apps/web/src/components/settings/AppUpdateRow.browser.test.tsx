import type { DesktopUpdateState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "../../state/desktopUpdate";
import { AppUpdateRow } from "./AppUpdateRow";

const upToDate: DesktopUpdateState = {
  enabled: true,
  status: "up-to-date",
  channel: "latest",
  currentVersion: "0.1.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

it("offers, downloads and explains a refused update from Settings", async () => {
  let publish = (_: DesktopUpdateState) => {};
  const downloadUpdate = vi.fn(async () => ({ accepted: true, completed: true, state: upToDate }));
  using _bridge = stubGlobal("desktopBridge", {
    downloadUpdate,
    getUpdateState: async () => upToDate,
    onUpdateState: (listener: typeof publish) => {
      publish = listener;
      return () => {};
    },
  });
  appAtomRegistry.refresh(desktopUpdateStateAtom);
  await using screen = await render(<AppUpdateRow />);
  await expect.element(screen.getByText("codeQomposer 0.1.0 is up to date.")).toBeVisible();

  const offered = {
    ...upToDate,
    status: "available" as const,
    availableVersion: "0.1.1",
  };
  await act(() => publish(offered));
  await expect.element(screen.getByText(/^0\.1\.1 is available/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Download", exact: true }));
  expect(downloadUpdate).toHaveBeenCalledOnce();

  const refused = "This update could not be verified as a codeQomposer release.";
  await act(() => publish({ ...offered, errorContext: "download", message: refused }));
  await expect.element(screen.getByText(refused)).toBeVisible();
});
