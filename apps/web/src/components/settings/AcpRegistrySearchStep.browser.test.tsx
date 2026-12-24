import { EnvironmentId, ProviderDriverKind, type AcpRegistrySearchAgent } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  result: null as { readonly agents: ReadonlyArray<AcpRegistrySearchAgent> } | null,
  error: null as string | null,
  isPending: false,
  canManage: true,
  refresh: vi.fn(),
  search: vi.fn(),
  prepare: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      searchAcpRegistry: ((input: unknown) => {
        state.search(input);
        return "search";
      }) as never,
    },
  };
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canManage,
  readEnvironmentScope: () => state.canManage,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.result,
    error: state.error,
    isPending: state.isPending,
    refresh: state.refresh,
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.prepare) as never,
}));

import { AcpRegistrySearchStep, useAcpRegistrySearch } from "./AcpRegistrySearchStep";

const environmentId = EnvironmentId.make("remote-device");
const gemini: AcpRegistrySearchAgent = {
  id: "gemini",
  name: "Gemini CLI",
  version: "1.2.3",
  description: "Google's agent",
  authors: ["Google <gemini-cli@google.com>", "Contributor"],
  license: "Apache-2.0",
  website: "https://example.com/docs",
  repository: "https://example.com/source",
  icon: null,
  distribution: "npx",
  integrity: "registry",
};

function Step({
  configured = false,
  keptLocalPath,
  onPrepared = vi.fn(),
  onLocalConfiguration = vi.fn(),
}: {
  readonly configured?: boolean;
  readonly keptLocalPath?: string;
  readonly onPrepared?: (agent: AcpRegistrySearchAgent | null) => void;
  readonly onLocalConfiguration?: () => void;
}) {
  const registry = useAcpRegistrySearch(environmentId, true);
  const [selected, setSelected] = useState<AcpRegistrySearchAgent | null>(null);
  return (
    <>
      <AcpRegistrySearchStep
        environmentId={environmentId}
        environmentLabel="Remote device"
        registry={registry}
        providerInstances={
          configured
            ? {
                acpRegistry_gemini: {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  config: { agentId: "gemini" },
                },
              }
            : {}
        }
        selectedId={selected?.id ?? null}
        onSelect={setSelected}
        onManualConfiguration={vi.fn()}
        onLocalConfiguration={onLocalConfiguration}
        keptLocalPath={keptLocalPath}
      />
      <button
        type="button"
        disabled={selected === null}
        onClick={() => void registry.prepare(selected!).then(onPrepared)}
      >
        Confirm add
      </button>
    </>
  );
}

function setup() {
  state.canManage = true;
  state.result = null;
  state.error = null;
  state.isPending = false;
  state.refresh.mockReset();
  state.search.mockReset();
  state.prepare.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { agentId: "gemini", version: "1.2.3", distribution: "npx", prepared: true },
  });
}

it("prepares nothing when an agent is chosen, and rechecks the grant on confirm", async () => {
  setup();
  state.result = { agents: [gemini] };
  const onPrepared = vi.fn();
  await using _screen = await render(<Step onPrepared={onPrepared} />);

  await page.getByRole("radio", { name: /Gemini CLI/ }).click();
  expect(state.prepare).not.toHaveBeenCalled();

  state.canManage = false;
  await page.getByRole("button", { name: "Confirm add" }).click();
  await vi.waitFor(() => expect(onPrepared).toHaveBeenCalledWith(null));
  expect(state.prepare).not.toHaveBeenCalled();
});

it("marks an agent that is already added and keeps it from being chosen", async () => {
  setup();
  state.result = { agents: [gemini] };
  await using _screen = await render(<Step configured />);

  await expect.element(page.getByRole("radio", { name: /Gemini CLI/ })).toBeDisabled();
  await expect.element(page.getByText("Already added")).toBeVisible();
});

it("ignores the late answer of a stopped search", async () => {
  setup();
  state.isPending = true;
  await using screen = await render(<Step />);

  await page.getByRole("button", { name: "Stop searching" }).click();
  await expect.element(page.getByText("Search stopped.")).toBeVisible();
  state.isPending = false;
  state.result = { agents: [gemini] };
  await screen.rerender(<Step />);

  await expect.element(page.getByText("Search stopped.")).toBeVisible();
  expect(page.getByRole("radio", { name: /Gemini CLI/ }).query()).toBeNull();
});

it("tells a failed search from no matches and keeps the local program entered earlier", async () => {
  setup();
  state.error = "The registry could not be reached.";
  const onLocalConfiguration = vi.fn();
  await using screen = await render(
    <Step keptLocalPath="C:\Tools\agent.exe" onLocalConfiguration={onLocalConfiguration} />,
  );

  await expect.element(page.getByText("The registry search failed.")).toBeVisible();
  await expect.element(page.getByText("C:\\Tools\\agent.exe")).toBeVisible();
  await page.getByRole("button", { name: "Use it instead" }).click();
  expect(onLocalConfiguration).toHaveBeenCalledTimes(1);

  state.error = null;
  state.result = { agents: [] };
  await screen.rerender(<Step />);
  await expect.element(page.getByText("No agent matches")).toBeVisible();
  expect(page.getByText("The registry search failed.").query()).toBeNull();
});
