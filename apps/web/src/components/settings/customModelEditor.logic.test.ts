import { ProviderDriverKind, type ModelCapabilities } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  acceptedReasoningValues,
  draftPreview,
  definitionFromDraft,
  draftFromDefinition,
  findDraftProblem,
  type CustomModelDraft,
} from "./customModelEditor.logic";

const draft = (overrides: Partial<CustomModelDraft>): CustomModelDraft => ({
  slug: "my-model",
  name: "",
  descriptors: [],
  ...overrides,
});

describe("customModelEditor.logic", () => {
  it("round-trips a definition through the draft, marking the current value as default", () => {
    const definition = definitionFromDraft(
      draft({
        name: " My Model ",
        descriptors: [
          {
            key: "a",
            type: "select",
            id: "reasoningEffort",
            label: "Reasoning",
            group: "Thinking",
            choices: [
              { key: "a1", id: "low", label: "Low", isDefault: false },
              { key: "a2", id: "high", label: "", isDefault: true },
            ],
          },
          { key: "b", type: "boolean", id: "fastMode", label: "Fast Mode", choices: [] },
        ],
      }),
    );

    expect(definition).toEqual({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            group: "Thinking",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "high", isDefault: true },
            ],
            currentValue: "high",
          },
          { id: "fastMode", label: "Fast Mode", type: "boolean" },
        ],
      },
    });

    const reopened = draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors[0]!.group).toBe("Thinking");
    expect(reopened.descriptors.map((descriptor) => descriptor.id)).toEqual([
      "reasoningEffort",
      "fastMode",
    ]);
    expect(reopened.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([
      false,
      true,
    ]);
  });
  it("accepts only effort values this account's models report, else the driver's preset", () => {
    const reported = (options: string[], promptInjectedValues?: string[]) => ({
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select" as const,
            options: options.map((id) => ({ id, label: id })),
            ...(promptInjectedValues ? { promptInjectedValues } : {}),
          },
          { id: "fastMode", label: "Fast", type: "boolean" as const },
        ],
      } as ModelCapabilities,
    });
    const claude = ProviderDriverKind.make("claudeAgent");
    const accepted = acceptedReasoningValues(
      [reported(["low", "high"]), reported(["high", "max", "ultrathink"], ["ultrathink"])],
      claude,
    );
    expect([...accepted.get("effort")!]).toEqual(["low", "high", "max"]);
    expect(accepted.has("fastMode")).toBe(false);
    // With no reported models, the preset's choices stand in.
    expect([...acceptedReasoningValues([], claude).get("effort")!]).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(acceptedReasoningValues([], null).size).toBe(0);

    const effort = (ids: string[]) =>
      draft({
        descriptors: [
          {
            key: "e",
            type: "select",
            id: "effort",
            label: "Reasoning",
            choices: ids.map((id) => ({ key: id, id, label: "", isDefault: false })),
          },
        ],
      });
    expect(findDraftProblem(effort(["low", "turbo"]), undefined, accepted)).toMatchObject({
      field: "choices",
      choiceKey: "turbo",
      message: 'Option 1: this provider doesn\'t accept "turbo". It accepts low, high, max.',
    });
    expect(findDraftProblem(effort(["low", "max"]), undefined, accepted)).toBeNull();
    // An option this account reports nothing about is the person's to define.
    expect(findDraftProblem(effort(["turbo"]))).toBeNull();
  });

  it("previews what the composer sends, leaving an option without a default to the provider", () => {
    expect(
      draftPreview(
        draft({
          slug: " my-model ",
          descriptors: [
            {
              key: "e",
              type: "select",
              id: "effort",
              label: "Reasoning",
              choices: [
                { key: "l", id: "low", label: "", isDefault: false },
                { key: "h", id: " high ", label: "", isDefault: true },
              ],
            },
            {
              key: "s",
              type: "select",
              id: "agent",
              label: "Agent",
              choices: [{ key: "b", id: "build", label: "", isDefault: false }],
            },
            { key: "f", type: "boolean", id: "fastMode", label: "Fast", choices: [] },
            {
              key: "t",
              type: "boolean",
              id: "thinking",
              label: "Thinking",
              choices: [],
              currentBooleanValue: true,
            },
          ],
        }),
      ),
    ).toEqual([
      { key: "model", value: '"my-model"', allowed: [] },
      { key: "effort", value: '"high"', allowed: ["low", "high"] },
      { key: "agent", value: null, allowed: ["build"] },
      { key: "fastMode", value: null, allowed: ["true", "false"] },
      { key: "thinking", value: "true", allowed: ["true", "false"] },
    ]);
  });
});
