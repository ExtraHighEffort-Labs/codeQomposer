import "~/index.css";

import {
  EnvironmentId,
  type EasDeviceHostConfig,
  SecretProviderId,
  SecretProviderKind,
  type SimlockDeviceHostConfig,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const sources = vi.hoisted(() => ({ list: [] as ReadonlyArray<unknown> }));

vi.mock(import("./SecretSourceInput"), async (original) => ({
  ...(await original()),
  useSecretSources: (() => sources.list) as never,
}));
vi.mock(import("../../state/device"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const unread = Atom.make(AsyncResult.initial());
  const account = Atom.make(
    AsyncResult.success({ signedInAs: "kim", credentialSource: "env", apps: [] }),
  );
  return {
    ...actual,
    deviceEasAccountCheck: (() => account) as never,
    deviceSimlockIdentityCheck: (() => unread) as never,
  };
});

import { render } from "../../../test/render";
import { EasDeviceHostEditor } from "./EasDeviceHostEditor";
import { SimlockDeviceHostEditor } from "./SimlockDeviceHostEditor";

const deskId = EnvironmentId.make("desk");
const vault = SecretProviderId.make("vault");
const easHost: EasDeviceHostConfig = {
  kind: "eas",
  id: "eas",
  label: "Expo",
  accessToken: "",
  maxConcurrentSessions: 1,
  maxSessionMinutes: 30,
  idleMinutes: 10,
};
const simlockHost: SimlockDeviceHostConfig = {
  kind: "simlock",
  id: "simlock",
  label: "Simlock",
  gatewayUrl: "https://gateway.example.ts.net:4700",
  agentToken: "",
  maxLeases: 2,
  maxLeaseMinutes: 60,
};

function setup() {
  sources.list = [{ id: vault, kind: SecretProviderKind.make("one_password"), label: "Vault" }];
}

const save = () => userEvent.click(page.getByRole("button", { name: "Save host" }));

/** Picks the provider, tries to save without a reference, then gives one. */
async function saveWithReference(label: string, onSave: () => void) {
  await userEvent.click(page.getByRole("combobox", { name: new RegExp(`^${label} source`) }));
  await userEvent.click(page.getByRole("option", { name: "Vault" }));
  const reference = page.getByRole("textbox", { name: `${label} reference` });
  await expect.element(reference).not.toHaveAttribute("aria-invalid", "true");

  await save();
  expect(onSave).not.toHaveBeenCalled();
  await expect.element(reference).toHaveFocus();
  await expect.element(reference).toHaveAttribute("aria-invalid", "true");
  await expect.element(reference).toHaveAccessibleDescription(/1Password reference/);

  await userEvent.fill(reference, "op://Shared/Host/token");
  await userEvent.keyboard("{Enter}");
  await expect.element(reference).not.toHaveAttribute("aria-invalid", "true");
  await save();
}

it("says what a Simlock token still needs and saves once it has it", async () => {
  setup();
  const onSave = vi.fn();
  await using _screen = await render(
    <SimlockDeviceHostEditor
      host={simlockHost}
      isNew={false}
      environments={[{ environmentId: deskId, label: "Desk", hosts: [simlockHost] }]}
      busy={false}
      onSave={onSave}
      onClose={() => {}}
    />,
  );

  await saveWithReference("Agent token", onSave);
  expect(onSave).toHaveBeenCalledExactlyOnceWith(
    simlockHost,
    new Map([
      [deskId, { kind: "new", value: { provider: vault, reference: "op://Shared/Host/token" } }],
    ]),
  );
});

it("says what an Expo token still needs and saves once it has it", async () => {
  setup();
  const onSave = vi.fn();
  await using _screen = await render(
    <EasDeviceHostEditor
      environmentId={deskId}
      host={easHost}
      isNew={false}
      busy={false}
      removed={false}
      onSave={onSave}
      onClose={() => {}}
    />,
  );

  await saveWithReference("Expo access token", onSave);
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    ...easHost,
    accessToken: { provider: vault, reference: "op://Shared/Host/token" },
  });
});

it("asks for the reference when an Expo account is checked without one", async () => {
  setup();
  await using _screen = await render(
    <EasDeviceHostEditor
      environmentId={deskId}
      host={easHost}
      isNew={false}
      busy={false}
      removed={false}
      onSave={() => {}}
      onClose={() => {}}
    />,
  );

  await userEvent.click(page.getByRole("combobox", { name: /^Expo access token source/ }));
  await userEvent.click(page.getByRole("option", { name: "Vault" }));
  await userEvent.click(page.getByRole("button", { name: "Check account" }));
  const reference = page.getByRole("textbox", { name: "Expo access token reference" });
  await expect.element(reference).toHaveFocus();
  await expect.element(reference).toHaveAttribute("aria-invalid", "true");
});
