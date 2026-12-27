import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import {
  ComposerEffortColumn,
  ComposerOptionsSection,
  describeComposerEffort,
} from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("devin"),
    models,
    model: "fusion",
    modelOptions,
    onModelOptionsChange,
  };
}

function Column() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <div data-effort-list>
        <ComposerEffortColumn traits={traits} />
        <ComposerOptionsSection traits={traits} />
      </div>
      <p role="status">{describeComposerEffort(traits, "bars", "sm").suffix}</p>
    </>
  );
}

it("draws an agent's reasoning as bars and keeps its mode out of the levels", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  const status = screen.getByRole("status");
  expect(status.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();
  await expect.element(status).toHaveTextContent("");

  const levels = screen.getByRole("radiogroup", { name: "Thinking" });
  await expect.element(levels.getByRole("radio")).toHaveLength(3);
  await expect.element(screen.getByRole("radio", { name: "Plan" })).not.toBeInTheDocument();

  // Up and Down walk from the levels through the option rows without opening their menus.
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  const speed = screen.getByRole("group", { name: "Speed" });
  const standard = speed.getByRole("button", { name: "Standard" });
  await expect.element(standard).toHaveFocus();
  // Left and Right move between a row's segments, and pressing the chosen one keeps it.
  await userEvent.keyboard("{Enter}");
  await expect.element(standard).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowRight}{Enter}");
  const fast = speed.getByRole("button", { name: "Fast" });
  await expect.element(fast).toHaveFocus();
  await expect.element(fast).toHaveAttribute("aria-pressed", "true");

  await userEvent.keyboard("{ArrowUp}");
  const mode = screen.getByRole("button", { name: "Session Mode: Bypass Permissions" });
  await expect.element(mode).toHaveFocus();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Bypass Permissions" }))
    .toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(mode).toHaveFocus();

  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");

  await userEvent.click(screen.getByRole("button", { name: "Session Mode: Bypass Permissions" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Plan" }));
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
});

it("moves between effort and option rows with arrow keys in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <Column />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    { router: false },
  );

  const medium = popoutWindow.document.querySelector<HTMLButtonElement>(
    '[role="radio"][aria-checked="true"]',
  );
  if (medium === null) throw new Error("expected checked Medium radio");
  medium.focus();
  expect(popoutWindow.document.activeElement).toBe(medium);

  const press = (key: string) =>
    act(async () => {
      const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
      popoutWindow.document.activeElement?.dispatchEvent(
        new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("Session Mode");

  await press("ArrowUp");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");
});

const choices = (...labels: ReadonlyArray<string>) =>
  labels.map((label) => ({ id: label.toLowerCase().replaceAll(" ", "-"), label }));

// Every option of the ZCode adapter 0.1.4, in its order and with the labels the provider sets.
const zcodeModel: ServerProviderModel = {
  slug: "GLM-5.4",
  name: "GLM-5.4",
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      {
        id: "thought",
        label: "Reasoning",
        type: "select",
        role: "reasoning",
        currentValue: "max",
        options: choices("Low", "High", "Max"),
      },
      {
        id: "context",
        label: "Skills",
        description: "Whether ZCode's skill list is part of the context.",
        group: "Tools",
        type: "select",
        currentValue: "auto",
        options: choices("Auto", "Standard", "Lean"),
      },
      {
        id: "toolLoading",
        label: "Tool loading",
        description: "Load optional tools when needed.",
        group: "Tools",
        type: "select",
        currentValue: "auto",
        options: choices("Auto", "On demand", "Direct"),
      },
      {
        id: "teamwork",
        label: "Agent teamwork",
        group: "Workers",
        type: "boolean",
        currentValue: false,
      },
      {
        id: "routing",
        label: "Model routing",
        group: "Tools",
        type: "select",
        currentValue: "manual",
        options: choices("Manual", "Maximum quality", "Balanced", "Economy", "Adaptive"),
      },
      {
        id: "workerMode",
        label: "Waiting for workers",
        group: "Workers",
        type: "select",
        currentValue: "background",
        options: choices("Background", "Wait for results", "Auto"),
      },
      {
        id: "maxWorkers",
        label: "Workers at once",
        group: "Workers",
        type: "select",
        currentValue: "native-limit",
        options: choices("Native limit", "1", "2", "3", "4", "6", "8"),
      },
      {
        id: "background",
        label: "Finished commands",
        group: "Tools",
        type: "select",
        currentValue: "with-next-prompt",
        options: choices("With next prompt", "Immediate follow-up"),
      },
      {
        id: "workerModel",
        label: "Worker model",
        group: "Workers",
        type: "select",
        currentValue: "role-default",
        options: choices("Role default", "Same as lead", "GLM-5.4", "GLM-5.3", "GLM-5.3-Flash"),
      },
      {
        id: "autoCompact",
        label: "Compact automatically",
        group: "Tools",
        type: "select",
        currentValue: "off",
        options: choices("Off", "70% of context", "80% of context", "90% of context"),
      },
    ],
  }),
};

const plainModels = Array.from({ length: 8 }, (_, index): ServerProviderModel => {
  const name = `Plain model ${index + 1}`;
  return {
    slug: name,
    name,
    isCustom: false,
    capabilities: createModelCapabilities({ optionDescriptors: [] }),
  };
});

const longNamedModel: ServerProviderModel = {
  slug: "long-named",
  name: "Long-named",
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      { id: "first", label: "First", type: "boolean", currentValue: false },
      { id: "second", label: "Second", type: "boolean", currentValue: false },
      {
        id: "approval",
        label: "Automatic approval of file edits",
        type: "select",
        currentValue: "only-inside-the-workspace",
        options: choices("Only inside the workspace", "Everywhere on this computer"),
      },
      {
        id: "short",
        label: "Mode",
        type: "select",
        currentValue: "a",
        options: choices("A", "B", "C", "D"),
      },
    ],
  }),
};

function ZCodePicker({
  models: pickerModels = [zcodeModel],
}: {
  models?: ReadonlyArray<ServerProviderModel>;
}) {
  const [slug, setSlug] = useState(pickerModels[0]!.slug);
  const [modelOptions, setModelOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const instanceId = ProviderInstanceId.make("zcode");
  const driver = ProviderDriverKind.make("zcode");
  const traits: TraitsSelectionInput = {
    provider: driver,
    instanceId,
    models: pickerModels,
    model: slug,
    modelOptions,
    onModelOptionsChange: (next) => setModelOptions(next ?? []),
  };
  return (
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model={slug}
      lockedProvider={null}
      instanceEntries={deriveProviderInstanceEntries([
        {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00.000Z",
          models: pickerModels,
          slashCommands: [],
          skills: [],
        },
      ])}
      modelOptionsByInstance={new Map([[instanceId, pickerModels]])}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={(_, next) => setSlug(next)}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      options={<ComposerOptionsSection traits={traits} />}
      footer={<button type="button">Full access</button>}
    />
  );
}

/** Whether the element shows whole, inside everything around it that clips. */
function isFullyShown(element: Element) {
  const box = element.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    if (box.top < clip.top - 0.5 || box.bottom > clip.bottom + 0.5) return false;
  }
  return true;
}

it.each([
  { width: 1200, height: 800, fits: true },
  { width: 390, height: 480, fits: false },
])("keeps ten options on one line each and in reach at $width px", async (viewport) => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(viewport.width, viewport.height);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await using screen = await render(<ZCodePicker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const lastRow = page.getByRole("button", { name: "Worker model: Role default" });
  await expect.element(lastRow).toBeInTheDocument();
  const menuRows = page
    .getByRole("button", {
      name: /^(Tool loading|Model routing|Finished|Compact|Waiting|Workers|Worker model).*: /,
    })
    .elements();
  expect(menuRows).toHaveLength(7);
  const names = (rows: ReadonlyArray<Element>) => rows.map((row) => row.getAttribute("aria-label"));

  if (viewport.fits) expect(names(menuRows.filter((row) => !isFullyShown(row)))).toEqual([]);
  const stacked = menuRows.filter((row) => {
    const [label, value] = row.querySelectorAll(":scope > span");
    return value!.getBoundingClientRect().top >= label!.getBoundingClientRect().bottom;
  });
  expect(names(stacked)).toEqual([]);

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "Max" })).toHaveFocus();
  for (let row = 0; row < 9; row += 1) await userEvent.keyboard("{ArrowDown}");
  await expect.element(lastRow).toHaveFocus();
  expect(isFullyShown(lastRow.element())).toBe(true);
  const scrollers = [];
  for (let box = lastRow.element().parentElement; box; box = box.parentElement) {
    const scrolls = /auto|scroll/.test(getComputedStyle(box).overflowY);
    if (scrolls && box.scrollHeight > box.clientHeight) scrollers.push(box);
  }
  expect(scrollers).toHaveLength(viewport.fits ? 0 : 1);
});

it.each([
  { place: "stays in view", before: 1 },
  { place: "ends up under the options", before: 6 },
])("ignores a second press after picking a model whose row $place", async ({ before }) => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1200, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  // Holds the clock the press guard reads, so a slow run cannot outlast it.
  vi.setSystemTime(Date.now());
  onTestFinished(() => void vi.useRealTimers());
  await using screen = await render(
    <div className="fixed bottom-4 left-4">
      <ZCodePicker models={[...plainModels.slice(0, before), zcodeModel]} />
    </div>,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const row = page.getByRole("option", { name: /GLM-5\.4/ });
  await expect.element(row).toBeVisible();
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
  const box = row.element().getBoundingClientRect();
  const origin = document.documentElement.getBoundingClientRect();
  const press = () =>
    userEvent.click(document.documentElement, {
      force: true,
      position: {
        x: box.left + box.width * 0.6 - origin.left,
        y: box.top + box.height / 2 - origin.top,
      },
    });
  const optionState = () => {
    const section = page.getByRole("group", { name: "Options" }).element();
    const controls = section.querySelectorAll("[aria-pressed], [aria-checked], [aria-expanded]");
    return Array.from(controls, (control) =>
      ["aria-label", "aria-pressed", "aria-checked", "aria-expanded"]
        .map((name) => control.getAttribute(name))
        .join(),
    );
  };

  await press();
  const level = page.getByRole("radio", { name: "Max" });
  await expect.element(level).toHaveFocus();
  const picked = optionState();
  await press();
  await expect.element(level).toHaveFocus();
  expect(optionState()).toEqual(picked);
  expect(row.element().getBoundingClientRect().top).toBeCloseTo(box.top, 0);

  // The keyboard is never held back.
  await userEvent.keyboard("{ArrowDown}{ArrowRight}{Enter}");
  await expect
    .element(page.getByRole("button", { name: "Standard", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  if (before === 1) return;
  // A deliberate press later on works: this row is covered, so it reaches the option there.
  const changed = optionState();
  vi.setSystemTime(Date.now() + 1000);
  await press();
  await expect.poll(optionState).not.toEqual(changed);
});

it("keeps the picked model when the list grows under a second press", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1200, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  vi.setSystemTime(Date.now());
  onTestFinished(() => void vi.useRealTimers());
  await using screen = await render(
    <div className="fixed bottom-4 left-4">
      <ZCodePicker models={[zcodeModel, ...plainModels]} />
    </div>,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const last = page.getByRole("option", { name: /Plain model 8/ });
  await expect.element(last).toBeInTheDocument();
  last.element().scrollIntoView({ block: "end" });
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
  const box = last.element().getBoundingClientRect();
  const origin = document.documentElement.getBoundingClientRect();
  const press = () =>
    userEvent.click(document.documentElement, {
      force: true,
      position: {
        x: box.left + box.width * 0.6 - origin.left,
        y: box.top + box.height / 2 - origin.top,
      },
    });
  await press();
  await expect.element(page.getByRole("group", { name: "Options" })).not.toBeInTheDocument();
  await press();
  await expect.element(last).toHaveAttribute("aria-selected", "true");
});

it("walks ungrouped options down each column and shows a cut value in full", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1200, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await using screen = await render(<ZCodePicker models={[longNamedModel]} />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const first = page.getByRole("switch", { name: "First" });
  const second = page.getByRole("switch", { name: "Second" });
  await expect.element(first).toBeVisible();
  const approval = page.getByRole("button", {
    name: "Automatic approval of file edits: Only inside the workspace",
  });
  const top = (element: Element) => Math.round(element.getBoundingClientRect().top);
  expect(top(second.element())).toBeGreaterThan(top(first.element()));
  expect(top(approval.element())).toBeLessThan(top(second.element()));

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(first).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(second).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(approval).toHaveFocus();
  const full = page.getByText("Automatic approval of file edits: Only inside the workspace");
  await expect.element(full).toBeVisible();

  const [label, value] = approval.element().querySelectorAll(":scope > span");
  const widths = [label!, value!].map((part) => part.getBoundingClientRect().width);
  expect(Math.min(...widths) / Math.max(...widths)).toBeGreaterThan(0.6);

  // A row that fits says nothing more.
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("button", { name: "Mode: A" })).toHaveFocus();
  await expect.element(page.getByText("Mode: A")).not.toBeInTheDocument();
});
