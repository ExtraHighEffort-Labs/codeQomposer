import { ProviderDriverKind, ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

function setupDockedPicker() {
  const instanceId = ProviderInstanceId.make("codex");
  const workId = ProviderInstanceId.make("codex_work");
  const entries = deriveProviderInstanceEntries(
    [instanceId, workId].map((id) => ({
      instanceId: id,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const, label: "Pro" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    })),
  );
  const options = new Map([
    [workId, [{ slug: "second", name: "Second model" }]],
    [
      instanceId,
      [
        { slug: "original", name: "Original model" },
        { slug: "second", name: "Second model" },
        { slug: "plain", name: "Plain model" },
      ],
    ],
  ]);
  // The last level is the selected one; "plain" has no effort to pick.
  const levels: Record<string, ReadonlyArray<string>> = {
    original: ["Low", "High"],
    second: ["Medium"],
    plain: [],
  };

  return function Picker({ startComparing = false }: { startComparing?: boolean }) {
    const [comparison, setComparison] = useState<ReadonlyArray<ModelSelection>>();
    const [model, setModel] = useState("original");
    const [account, setAccount] = useState(instanceId);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={account}
        startComparing={startComparing}
        {...(comparison ? { selectedModels: comparison } : {})}
        {...(startComparing
          ? {
              onToggleModel: (id: ProviderInstanceId, selected: string) =>
                setComparison([
                  { instanceId: account, model },
                  { instanceId: id, model: selected },
                ]),
            }
          : {})}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(id, selected) => {
          setComparison(undefined);
          setAccount(id);
          setModel(selected);
        }}
        effortColumn={(levels[model] ?? []).map((level, index, all) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={index === all.length - 1}
            data-effort-row
            data-effort-level
          >
            {level}
          </button>
        ))}
      />
    );
  };
}

it("stages the shortcut's second account until Use both and retains the first on Cancel", async () => {
  const Picker = setupDockedPicker();
  await using screen = await render(<Picker startComparing />);
  const trigger = screen.getByRole("button", { name: "Choose model" });
  await trigger.click();
  const useBoth = page.getByRole("button", { name: "Use both" });
  await expect.element(useBoth).toBeDisabled();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(useBoth).toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("radio", { name: "High" })).toBeVisible();
  await expect.element(trigger.getByText("Original model", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect.element(useBoth).toBeDisabled();
  await page.getByPlaceholder("Search by model or task").fill("work second");
  await page.getByRole("option", { name: /Second model.*Work/ }).click();
  await useBoth.click();
  await expect.element(useBoth).not.toBeInTheDocument();
  await expect
    .element(trigger.getByText("Original model, Second model", { exact: true }))
    .toBeVisible();
  await trigger.click();
  await expect.element(page.getByRole("button", { name: "Use one" })).toBeVisible();
  await expect.element(useBoth).not.toBeInTheDocument();
});

it("starts comparing when the shortcut is used while the picker is already open", async () => {
  const Picker = setupDockedPicker();
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Second model/ })).toBeVisible();
  await screen.rerender(<Picker startComparing />);
  await page.getByRole("option", { name: /Second model/ }).click();
  await page.getByRole("button", { name: "Use both" }).click();
  await expect
    .element(screen.getByText("Original model, Second model", { exact: true }))
    .toBeVisible();
});

it("keeps a docked picker open after a pick and hands focus to that model's effort", async () => {
  const Picker = setupDockedPicker();
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search by model or task");
  await expect.element(search).toHaveFocus();
  await search.fill("main second");
  await expect.element(page.getByRole("option", { name: /Second model.*Main/ })).toBeVisible();
  await expect.element(page.getByRole("option")).toHaveLength(1);
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(search).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(page.getByRole("option", { name: /Plain model/ })).toBeVisible();
  await page.getByRole("option", { name: /Original model/ }).click();
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();

  await page.getByRole("option", { name: /Plain model/ }).click();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});
