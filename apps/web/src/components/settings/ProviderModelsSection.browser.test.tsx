import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { type ComponentProps, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { ProviderModelsSection } from "./ProviderModelsSection";

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function section(props: Partial<ComponentProps<typeof ProviderModelsSection>>) {
  return (
    <ProviderModelsSection
      instanceId={ProviderInstanceId.make("claude")}
      driverKind={ProviderDriverKind.make("claude")}
      models={[]}
      customModels={[]}
      canManageCustomModels
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onChange={async () => true}
      onHiddenModelsChange={() => {}}
      onFavoriteModelsChange={() => {}}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => {}}
      {...props}
    />
  );
}

it("explains a model ID that cannot be added, under its field", async () => {
  const onChange = vi.fn(async () => true);
  const offered = { slug: "offered", name: "Offered", capabilities: null, isCustom: false };
  await using screen = await render(section({ onChange, models: [offered] }));
  await userEvent.click(screen.getByRole("button", { name: "Add custom model" }));
  const id = screen.getByRole("textbox", { name: "Model ID" });

  await userEvent.keyboard("{Enter}");
  await expect.element(id).toHaveAccessibleDescription("Enter the ID of the model to add.");
  await expect.element(id).toHaveAttribute("aria-invalid", "true");

  await userEvent.fill(id, "offered");
  await expect.element(id).not.toHaveAttribute("aria-invalid");
  await userEvent.keyboard("{Enter}");
  await expect.element(id).toHaveAccessibleDescription("This provider already offers that model.");
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps custom model drafts until they save, so a failed save can be retried", async () => {
  const saves: Array<(saved: boolean) => void> = [];
  const onChange = () => new Promise<boolean>((resolve) => saves.push(resolve));
  const kept = { slug: "kept-model", name: "kept-model", capabilities: null };
  await using screen = await render(
    section({ onChange, models: [{ ...kept, isCustom: true }], customModels: [kept] }),
  );
  const addCustomModel = screen.getByRole("button", { name: "Add custom model" });
  const input = screen.getByRole("textbox", { name: "Model ID" });
  const add = screen.getByRole("button", { name: "Add", exact: true });

  await userEvent.click(addCustomModel);
  await userEvent.type(input, "my-model{Enter}");
  await expect.element(add).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  expect(saves).toHaveLength(1);
  await act(() => saves[0]!(false));
  await expect.element(add).toBeEnabled();
  await expect.element(input).toHaveValue("my-model");

  await userEvent.click(add);
  await act(() => saves[1]!(true));
  await expect.element(input).not.toBeInTheDocument();

  // A save the user cancelled must not close the draft opened after it.
  await userEvent.click(addCustomModel);
  await userEvent.type(input, "other-model{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(addCustomModel);
  await act(() => saves[2]!(true));
  await expect.element(add).toBeEnabled();

  // The editor takes the list's place until it closes.
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(screen.getByRole("button", { name: "Edit kept-model", exact: true }));
  const displayName = screen.getByRole("textbox", { name: "Model name", exact: true });
  await userEvent.fill(displayName, "Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[3]!(false));
  await expect.element(displayName).toHaveValue("Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[4]!(true));
  await expect.element(displayName).not.toBeInTheDocument();
});
it("removes a custom model only once confirmed, and offers a retry when the save fails", async () => {
  const saves: Array<(saved: boolean) => void> = [];
  const onChange = vi.fn(() => new Promise<boolean>((resolve) => saves.push(resolve)));
  const onModelOrderChange = vi.fn();
  const kept = { slug: "kept-model", name: "kept-model", capabilities: null };
  await using screen = await render(
    section({
      onChange,
      onModelOrderChange,
      models: [{ ...kept, isCustom: true }],
      customModels: [kept],
      modelOrder: ["kept-model"],
    }),
  );
  const remove = screen.getByRole("button", { name: "Remove kept-model", exact: true });
  await userEvent.click(remove);
  await userEvent.click(screen.getByRole("alertdialog").getByRole("button", { name: "Cancel" }));
  expect(onChange).not.toHaveBeenCalled();

  await userEvent.click(remove);
  await userEvent.click(
    screen.getByRole("alertdialog").getByRole("button", { name: "Remove custom model" }),
  );
  expect(onChange).toHaveBeenLastCalledWith([]);
  await act(() => saves[0]!(false));
  await expect
    .element(
      screen
        .getByRole("alert")
        .getByText("kept-model wasn't removed. It's still in the list.", { exact: true }),
    )
    .toBeVisible();
  expect(onModelOrderChange).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(() => saves[1]!(true));
  expect(onModelOrderChange).toHaveBeenCalledWith([]);
});

it("resets only this provider's visibility, favorites and order after confirming", async () => {
  const onHiddenModelsChange = vi.fn();
  const onFavoriteModelsChange = vi.fn();
  const onModelOrderChange = vi.fn();
  const model = (slug: string) => ({ slug, name: slug, capabilities: null, isCustom: false });
  await using screen = await render(
    section({
      models: [model("a"), model("b")],
      hiddenModels: ["a"],
      favoriteModels: ["b"],
      modelOrder: ["b", "a"],
      onHiddenModelsChange,
      onFavoriteModelsChange,
      onModelOrderChange,
    }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Reset list" }));
  await userEvent.click(
    screen.getByRole("alertdialog").getByRole("button", { name: "Reset list" }),
  );
  expect(onHiddenModelsChange).toHaveBeenCalledWith([], ["a"]);
  expect(onFavoriteModelsChange).toHaveBeenCalledWith([]);
  expect(onModelOrderChange).toHaveBeenCalledWith([]);
});

const models: ServerProviderModel[] = ["a", "b", "c", "d", "e"].map((id) => ({
  slug: `model-${id}`,
  name: `Model ${id.toUpperCase()}`,
  isCustom: false,
  capabilities: null,
}));

function StatefulModelsSection() {
  const [hiddenModels, setHiddenModels] = useState<ReadonlyArray<string>>(
    models.map((model) => model.slug),
  );
  return section({ models, hiddenModels, onHiddenModelsChange: setHiddenModels });
}

const rowSlugs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-model-slug]"), (row) =>
    row.getAttribute("data-model-slug"),
  );

it("keeps a model in place when it is shown again after hiding all", async () => {
  await using screen = await render(<StatefulModelsSection />);
  const order = models.map((model) => model.slug);
  expect(rowSlugs(screen.container)).toEqual(order);

  const toggle = screen.getByRole("switch", { name: "Show Model C in the model picker" });
  await toggle.click();
  await expect.element(toggle).toBeChecked();

  expect(rowSlugs(screen.container)).toEqual(order);
});

it("regroups the list when all models are hidden and shown again", async () => {
  await using screen = await render(<StatefulModelsSection />);
  const toggle = screen.getByRole("switch", { name: "Show Model C in the model picker" });
  await toggle.click();
  await expect.element(toggle).toBeChecked();

  await screen.getByRole("button", { name: "Hide all" }).click();
  await screen.getByRole("button", { name: "Show all" }).click();
  await expect.element(toggle).toBeChecked();

  expect(rowSlugs(screen.container)).toEqual(models.map((model) => model.slug));
});

it("names the custom model field and links its error for screen readers", async () => {
  await using screen = await render(section({}));
  await userEvent.click(screen.getByRole("button", { name: "Add custom model" }));
  const input = screen.getByRole("textbox", { name: "Model ID" });
  await expect.element(input).not.toHaveAttribute("aria-invalid", "true");

  await userEvent.type(input, "{Enter}");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Enter the ID of the model to add.");
  await expect.element(input).toHaveAttribute("aria-invalid", "true");
  await expect.element(input).toHaveAccessibleDescription("Enter the ID of the model to add.");
});
