import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTraitsTriggerDisplay,
  fitsInlineChoices,
  getDescriptorStringValue,
  groupProviderOptions,
  pinnedOptionsMinHeight,
} from "./modelTraits.ts";

describe("buildTraitsTriggerDisplay", () => {
  it.each([
    { currentValue: undefined, defaultValue: undefined, value: null, label: "Thinking" },
    { currentValue: undefined, defaultValue: "high", value: "high", label: "High" },
    { currentValue: "low", defaultValue: undefined, value: "low", label: "Low" },
    { currentValue: "max", defaultValue: "high", value: "max", label: "Max" },
    { id: "effort", currentValue: undefined, defaultValue: undefined, value: null, label: "" },
  ])("labels Pi thinking without inventing a selection: $label ($value)", (input) => {
    const descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> = {
      id: input.id ?? "thinking",
      label: "Thinking",
      type: "select",
      options: ["low", "high", "max"].map((id) => ({
        id,
        label: id[0]!.toUpperCase() + id.slice(1),
        ...(id === input.defaultValue ? { isDefault: true } : {}),
      })),
      ...(input.currentValue ? { currentValue: input.currentValue } : {}),
    };

    expect(
      buildTraitsTriggerDisplay({
        descriptors: [descriptor],
        primarySelectDescriptorId: descriptor.id,
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe(input.label);
    expect(getDescriptorStringValue(descriptor)).toBe(input.value);
  });

  it("keeps the Fast indicator when a custom preset's tier labels are translated", () => {
    const display = buildTraitsTriggerDisplay({
      descriptors: [
        {
          id: "serviceTier",
          label: "Velocidad",
          type: "select",
          options: [
            { id: "default", label: "Estándar", isDefault: true },
            { id: "fast", label: "Rápido" },
          ],
          currentValue: "fast",
        },
      ],
      primarySelectDescriptorId: null,
      ultrathinkPromptControlled: false,
    });

    expect(display).toMatchObject({ label: "Rápido", speedIcon: "fast" });
  });
});

describe("groupProviderOptions", () => {
  const toggle = (id: string, group?: string): ProviderOptionDescriptor => ({
    id,
    label: id,
    type: "boolean",
    ...(group ? { group } : {}),
  });

  it("lists ungrouped options first, then each group where it first appears", () => {
    const groups = groupProviderOptions([
      toggle("skills", "Tools"),
      toggle("teamwork", "Workers"),
      toggle("permissions"),
      toggle("routing", "Tools"),
    ]);
    expect(groups.map(({ group, options }) => [group, options.map(({ id }) => id)])).toEqual([
      [null, ["permissions"]],
      ["Tools", ["skills", "routing"]],
      ["Workers", ["teamwork"]],
    ]);
    expect(pinnedOptionsMinHeight(groups)).toBe(464);
    expect(pinnedOptionsMinHeight(groupProviderOptions([toggle("fastMode")]))).toBe(400);
  });
});

describe("fitsInlineChoices", () => {
  it.each([
    { label: "Skills", choices: ["Auto", "Standard", "Lean"], fits: true },
    { label: "Context Window", choices: ["200k", "1M"], fits: true },
    { label: "Tool loading", choices: ["Auto", "On demand", "Direct"], fits: false },
    { label: "Size", choices: ["1", "2", "3", "4"], fits: false },
    { label: "Agent", choices: ["Build"], fits: false },
    { label: "Mode", choices: ["Build", "Plan"], role: "mode" as const, fits: false },
    { label: "Effort", choices: ["Low", "High", "Ultrathink"], hidden: ["Ultrathink"], fits: true },
  ])("$label with $choices: $fits", ({ label, choices, role, hidden, fits }) => {
    expect(
      fitsInlineChoices({
        id: "option",
        label,
        type: "select",
        options: choices.map((choice) => ({ id: choice, label: choice })),
        ...(role ? { role } : {}),
        ...(hidden ? { promptInjectedValues: hidden } : {}),
      }),
    ).toBe(fits);
  });
});
