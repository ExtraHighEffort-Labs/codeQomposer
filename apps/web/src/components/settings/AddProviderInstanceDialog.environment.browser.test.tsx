import { EnvironmentId, ProviderDriverKind, type AcpRegistrySearchAgent } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  onCreated: vi.fn(),
  canManageProviders: true,
}));
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
const registry = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  useAcpRegistrySearch: (() => ({
    query: "",
    submittedQuery: "",
    search: { data: null, error: null, isPending: false, refresh: () => undefined },
    stopped: false,
    preparingId: null,
    prepareError: null,
    type: () => undefined,
    submit: () => undefined,
    stop: () => undefined,
    clearPrepareError: () => undefined,
    prepare: registry.prepare,
  })) as never,
  AcpRegistrySearchStep: ((props: {
    onSelect: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onSelect(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
    onCreated={actions.onCreated}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

const chooseSource = (label: string) =>
  act(async () => {
    const found = [...document.querySelectorAll<HTMLLabelElement>(".s2-b02-source")].find(
      (element) => element.querySelector("b")?.textContent?.trim() === label,
    );
    expect(found, `source ${label}`).toBeDefined();
    found!.querySelector("input")!.click();
  });

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  actions.onCreated.mockReset();
  registry.prepare.mockReset().mockResolvedValue(preparedAgent);
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("names another agent of a configured driver apart from the ones already there", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex 2",
        config: { setupMode: "existing" },
      },
    });
  });

  it("explains an instance ID that cannot be used once the field is left", async () => {
    setup();
    await using screen = await render(dialog());
    const id = input("#add-provider-instance-id");
    const problem = screen.getByRole("alert");

    await userEvent.fill(id, "9 bad");
    await expect.element(problem).not.toBeInTheDocument();
    await act(async () => id.blur());
    await expect.element(problem).toBeVisible();
    expect(id.getAttribute("aria-invalid")).toBe("true");
    expect(id.getAttribute("aria-describedby")).toContain("add-provider-instance-id-error");

    await userEvent.fill(id, "codex_work");
    await act(async () => id.blur());
    await expect.element(problem).not.toBeInTheDocument();
    expect(id.getAttribute("aria-invalid")).toBeNull();
  });

  it("adds nothing for a taken ID or a name another agent of the driver already shows", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_work: { driver: "codex", displayName: "Work" } },
    });
    await using _screen = await render(dialog());
    await type("#add-provider-instance-id", "codex_work");
    await type("#add-provider-label", "work");
    await click("Add provider");

    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Another provider already uses 'codex_work'.");
    expect(document.body.textContent).toContain("is already called “Work”");
    expect(document.activeElement?.id).toBe("add-provider-label");
  });

  it("prepares a chosen registry agent only on confirm and awaits an atomic create", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await chooseSource("ACP Registry");
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("Version 4.2.0, binary");
    expect(registry.prepare).not.toHaveBeenCalled();
    await click("Continue to sign-in");
    expect(registry.prepare).toHaveBeenCalledWith(preparedAgent);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    expect(actions.onCreated).not.toHaveBeenCalled();
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(actions.onCreated).toHaveBeenCalledExactlyOnceWith(
      "acpRegistry_kilo_code",
      "acpRegistry",
    );
  });

  it("adds nothing when the dialog is cancelled before preparation answers", async () => {
    setup();
    const preparation = deferred<AcpRegistrySearchAgent | null>();
    registry.prepare.mockReturnValueOnce(preparation.promise);
    await using _screen = await render(dialog());
    await chooseSource("ACP Registry");
    await click("Use Kilo Code");
    await click("Continue to sign-in");
    await click("Cancel");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);

    await act(async () => preparation.resolve(preparedAgent));
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
  });

  it("keeps a local command while the registry is explored, then creates it without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await chooseSource("Local ACP command");
    await click("Add provider");
    expect(document.body.textContent).toContain("Enter the program to run.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-acpRegistry-local-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await chooseSource("ACP Registry");
    await chooseSource("Local ACP command");
    expect(input("#add-provider-acpRegistry-local-commandPath").value).toBe("dsh");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add provider");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(signInStep()).toBeNull();
  });
});
