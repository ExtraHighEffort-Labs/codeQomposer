import { createContext, useContext } from "react";
import "~/index.css";

import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import * as atomCommands from "../../state/use-atom-command";

const WriteAccess = createContext(true);

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: function useWritable(
    environments: ReadonlyArray<{ environmentId: string }>,
  ) {
    const allowed = useContext(WriteAccess);
    return new Set(allowed ? environments.map(({ environmentId }) => environmentId) : []);
  } as never,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: vi.fn(() => vi.fn()) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environment = {
      environmentId: "env",
      label: "Build workstation",
      serverConfig: {
        keybindings: compileResolvedKeybindingsConfig([
          { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
        ]),
        keybindingsConfigPath: null,
        availableEditors: [],
      },
    };
    return {
      scope: { kind: "environment" },
      groups: [],
      search: { machine: environment.environmentId },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      targets: [],
      target: null,
    };
  }) as never,
}));
// Mounting every default row takes seconds on a loaded CI runner and timed these tests out.
const shownCommands = new Set([
  "sidebar.toggle",
  "composer.sendBackground",
  "chat.citeSelection",
  "rightPanel.toggle",
  "terminal.toggle",
]);
vi.mock(import("./KeybindingsSettings.logic"), async (original) => {
  const logic = await original();
  return {
    ...logic,
    buildKeybindingRows: (...args) =>
      logic.buildKeybindingRows(...args).filter((row) => shownCommands.has(row.command)),
    buildKeybindingCommandOptions: (...args) =>
      logic.buildKeybindingCommandOptions(...args).filter((command) => shownCommands.has(command)),
  };
});
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";

const existingPill = page.getByRole("button", { name: /^Edit shortcut for Toggle sidebar:/ });

it("unassigns a default shortcut and restores its condition when one is assigned again", async () => {
  const mutate = vi.fn(async () => ({ _tag: "Success", value: [] }));
  await vi.mocked(atomCommands.useAtomCommand).withImplementation(
    () => mutate as never,
    async () => {
      await using screen = await render(<KeybindingsSettingsPanel />);

      await screen.getByRole("button", { name: "Actions for Toggle sidebar" }).click();
      await screen.getByRole("menuitem", { name: "Unassign" }).click();
      expect(mutate).toHaveBeenLastCalledWith({
        environmentId: "env",
        input: {
          command: "sidebar.toggle",
          key: "mod+b",
          when: "false",
          replace: { command: "sidebar.toggle", key: "mod+b" },
        },
      });

      const unassigned = screen.getByRole("button", {
        name: "Edit shortcut for Start in the background: Unassigned",
      });
      const save = screen.getByRole("button", { name: "Save" });
      await unassigned.click();
      await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
      await expect.element(save).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(save).not.toBeInTheDocument();

      // Its own keys again: shown before they are saved.
      await unassigned.click();
      await userEvent.keyboard("{Control>}{Alt>}{Enter}{/Alt}{/Control}");
      await expect.element(save).toBeVisible();
      await expect.element(unassigned).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await expect.element(save).not.toBeInTheDocument();

      await unassigned.click();
      await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
      await save.click();
      expect(mutate).toHaveBeenLastCalledWith({
        environmentId: "env",
        input: expect.objectContaining({
          command: "composer.sendBackground",
          when: "composerFocus && draftThreadRoute",
          replace: { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
        }),
      });
    },
  );
});

it("finds a command with no shortcut in search and assigns one", async () => {
  const mutate = vi.fn(async () => ({ _tag: "Success", value: [] }));
  await vi.mocked(atomCommands.useAtomCommand).withImplementation(
    () => mutate as never,
    async () => {
      await using screen = await render(<KeybindingsSettingsPanel />);

      await userEvent.type(screen.getByRole("searchbox", { name: "Search shortcuts" }), "cite");
      await screen
        .getByRole("button", { name: "Record shortcut for Cite the selected text" })
        .click();
      await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
      await screen.getByRole("button", { name: "Save" }).click();
      expect(mutate).toHaveBeenLastCalledWith({
        environmentId: "env",
        input: expect.objectContaining({
          command: "chat.citeSelection",
          key: expect.any(String),
        }),
      });
    },
  );
});

it("re-enables Save when a When editor closes on an expression it could not parse", async () => {
  await using screen = await render(
    <RegistryProvider>
      <KeybindingsSettingsPanel />
    </RegistryProvider>,
  );
  const whenTrigger = screen.getByRole("button", { name: /^Edit when Toggle terminal applies/ });
  const expression = screen.getByRole("textbox", { name: "As an expression" });

  await screen.getByRole("button", { name: /^Edit shortcut for Toggle terminal:/ }).click();
  await screen.getByText("Advanced", { exact: true }).click();
  await whenTrigger.click();
  await userEvent.type(expression, "terminalFocus");
  await userEvent.type(expression, " &&");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  await userEvent.keyboard("{Escape}");
  await whenTrigger.click();

  await expect.element(expression).toHaveValue("terminalFocus");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});
it("explains a conflict under the shortcut and puts the keys back on Cancel", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  const pill = screen.getByRole("button", { name: /^Edit shortcut for Toggle sidebar:/ });

  await pill.click();
  await userEvent.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");

  const keys = screen.getByRole("textbox", { name: "Keys for Toggle sidebar" });
  await expect.element(keys).toHaveAccessibleDescription(/already runs “Toggle right panel”/);
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel" }).click();

  await expect.element(pill).toHaveFocus();
  await expect
    .element(screen.getByText(/already runs “Toggle right panel”/))
    .not.toBeInTheDocument();
});

it("ties the reason an expression cannot be read to its field", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  await existingPill.click();
  await screen.getByText("Advanced", { exact: true }).click();
  await screen.getByRole("button", { name: /^Edit when Toggle sidebar applies/ }).click();
  const expression = screen.getByRole("textbox", { name: "As an expression" });

  await expression.fill("terminalFocus");
  const negate = screen.getByRole("button", { name: "Negate terminalFocus" });
  await expression.fill("terminalFocus &&");
  await expect.element(expression).toHaveAttribute("aria-invalid", "true");
  await expect
    .element(expression)
    .toHaveAccessibleDescription("Join condition names with !, &&, || and parentheses.");
  await negate.click({ force: true });
  await expect.element(expression).toHaveValue("terminalFocus &&");

  await expression.fill("terminalFocus");
  await expect.element(expression).not.toHaveAttribute("aria-invalid", "true");
  await negate.click();
  await expect.element(expression).toHaveValue("!terminalFocus");
});

it.each(["changed", "recording"])(
  "drops a %s shortcut when the connection can no longer change it",
  async (state) => {
    const panel = (allowed: boolean) => (
      <WriteAccess value={allowed}>
        <KeybindingsSettingsPanel />
      </WriteAccess>
    );
    await using screen = await render(panel(true));
    await screen.getByRole("button", { name: /^Edit shortcut for Toggle sidebar:/ }).click();
    if (state === "changed") {
      await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
      await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    }

    await screen.rerender(panel(false));
    await expect.element(screen.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await expect.element(screen.getByText("Esc keeps the current keys.")).not.toBeInTheDocument();
    expect(screen.container.querySelector("[data-editing]")).toBeNull();

    await screen.rerender(panel(true));
    await expect
      .element(screen.getByRole("button", { name: /^Edit shortcut for Toggle sidebar:.*B$/ }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
  },
);

it("offers a way back when the search finds nothing", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  const search = screen.getByRole("searchbox", { name: "Search shortcuts" });

  await search.fill("zebra crossing");
  await screen.getByRole("button", { name: "Clear search" }).click();

  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
});
