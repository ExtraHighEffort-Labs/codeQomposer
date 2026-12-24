import "~/index.css";

import { EnvironmentId, type SshDeviceHostConfig } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DeviceHostEditor } from "./DeviceHostEditor";

const host: SshDeviceHostConfig = { kind: "ssh", id: "mac", label: "", target: "" };
const targets = [{ environmentId: EnvironmentId.make("desk"), label: "Desk", connected: true }];

it("says what is wrong under each field and saves once every field is right", async () => {
  const onSave = vi.fn();
  await using _screen = await render(
    <DeviceHostEditor
      host={host}
      isNew
      targets={targets}
      busy={false}
      removed={false}
      onSave={onSave}
      onClose={() => {}}
    />,
  );

  const name = page.getByRole("textbox", { name: "Name" });
  const target = page.getByRole("textbox", { name: "SSH target" });
  await userEvent.fill(target, "-oops");
  await userEvent.click(page.getByRole("button", { name: "Save host" }));
  await expect.element(name).toHaveFocus();
  await expect.element(name).toHaveAccessibleDescription("Enter a name.");
  await expect.element(target).toHaveAccessibleDescription(/no dash at the start/);
  expect(onSave).not.toHaveBeenCalled();

  await userEvent.fill(name, "Mac mini");
  await userEvent.fill(target, "build@mac-mini");
  await expect.element(target).not.toHaveAttribute("aria-invalid");
  await userEvent.click(page.getByText("SSH options"));
  const port = page.getByRole("spinbutton", { name: "Port" });
  await userEvent.fill(port, "99999");
  await userEvent.click(page.getByText("SSH options"));
  await userEvent.click(page.getByRole("button", { name: "Save host" }));
  // A folded field opens to show what is wrong with it.
  await expect.element(port).toHaveFocus();
  await expect.element(port).toHaveAccessibleDescription(/1 to 65535/);
  expect(onSave).not.toHaveBeenCalled();

  await userEvent.fill(port, "2222");
  await userEvent.click(page.getByRole("button", { name: "Save host" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    kind: "ssh",
    id: "mac",
    label: "Mac mini",
    target: "build@mac-mini",
    port: 2222,
  });
});

it.each(["12e", "-"])("does not save a host whose port reads %s", async (text) => {
  const onSave = vi.fn();
  await using _screen = await render(
    <DeviceHostEditor
      host={{ ...host, label: "Mac mini", target: "build@mac-mini" }}
      isNew
      targets={targets}
      busy={false}
      removed={false}
      onSave={onSave}
      onClose={() => {}}
    />,
  );

  await userEvent.click(page.getByText("SSH options"));
  const port = page.getByRole("spinbutton", { name: "Port" });
  await userEvent.type(port, text);
  await userEvent.click(page.getByRole("button", { name: "Save host" }));
  await expect.element(port).toHaveFocus();
  await expect.element(port).toHaveAccessibleDescription(/1 to 65535/);
  expect(onSave).not.toHaveBeenCalled();

  await userEvent.clear(port);
  await userEvent.click(page.getByRole("button", { name: "Save host" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    kind: "ssh",
    id: "mac",
    label: "Mac mini",
    target: "build@mac-mini",
  });
});
