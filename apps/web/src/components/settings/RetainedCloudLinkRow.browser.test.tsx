import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const link = vi.hoisted(() => ({
  data: null as null | { linked: boolean; linkRevoked: boolean; connectAvailable?: boolean },
  failed: false,
}));
const unlink = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ _tag: "Success" as const })));
const confirm = vi.hoisted(() => ({ answer: true, asked: "" }));
vi.mock(import("~/cloud/publicConfig"), async (load) => ({
  ...(await load()),
  hasCloudPublicConfig: () => false,
}));
vi.mock(import("~/cloud/cloudLinkState"), async (load) => ({
  ...(await load()),
  useRetainedCloudLink: (() => ({ ...link, refresh: () => {} })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (load) => ({
  ...(await load()),
  useAtomCommand: (() => unlink) as never,
}));
vi.mock(import("../../confirmDialog"), async (load) => ({
  ...(await load()),
  requestConfirmDialog: async (message: string) => {
    confirm.asked = message;
    return confirm.answer;
  },
}));

import { render } from "../../../test/render";
import { CloudLinkRow } from "./SavedEnvironmentRows";

const environmentId = EnvironmentId.make("local");
const row = (canManageRelay = true) => (
  <CloudLinkRow
    environmentId={environmentId}
    canReadRelay
    canManageRelay={canManageRelay}
    connectDeviceApproval={null}
  />
);

it("describes a saved link by what the server says, and unlinks only when the owner confirms", async () => {
  // A server without hosted services in its build: the link is paused there.
  link.data = { linked: true, linkRevoked: false, connectAvailable: false };
  unlink.mockClear();
  await using screen = await render(row());
  await expect.element(screen.getByText("Saved hosted link")).toBeVisible();
  await expect.element(screen.getByText("Paused on this server")).toBeVisible();
  await expect
    .element(screen.getByText("Its saved credentials stay until you unlink.", { exact: false }))
    .toBeVisible();

  confirm.answer = false;
  await screen.getByRole("button", { name: "Unlink" }).click();
  expect(unlink).not.toHaveBeenCalled();

  confirm.answer = true;
  await screen.getByRole("button", { name: "Unlink" }).click();
  // No hosted session is involved: only the environment's own saved link is removed.
  await vi.waitFor(() =>
    expect(unlink).toHaveBeenCalledWith({ target: { environmentId }, clerkToken: null }),
  );
});

it("says a server with hosted services keeps using its link, and guesses nothing for an older one", async () => {
  // A server with hosted services keeps using its link, whatever this app was built with.
  link.data = { linked: true, linkRevoked: false, connectAvailable: true };
  {
    await using screen = await render(row());
    await expect.element(screen.getByText("Linked on this server")).toBeVisible();
    await expect.element(screen.getByText("keeps using it", { exact: false })).toBeVisible();
    confirm.answer = false;
    await screen.getByRole("button", { name: "Unlink" }).click();
    expect(confirm.asked).toContain("The server stops using its hosted relay");
  }
  // An older server does not say, so nothing is guessed from this app's build.
  link.data = { linked: true, linkRevoked: false };
  await using screen = await render(row());
  await expect.element(screen.getByText("Saved on this server")).toBeVisible();
  await expect.element(screen.getByText("Paused", { exact: false })).not.toBeInTheDocument();
});

it("needs the Manage relay permission to unlink and shows nothing for an unlinked environment", async () => {
  link.data = { linked: true, linkRevoked: true };
  await using screen = await render(row(false));
  await expect.element(screen.getByText("Revoked")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Unlink" })).toBeDisabled();

  link.data = { linked: false, linkRevoked: false };
  await screen.rerender(row(true));
  await expect.element(screen.getByText("Saved hosted link")).not.toBeInTheDocument();
});
