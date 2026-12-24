import {
  DEFAULT_UNIFIED_SETTINGS,
  type SnoozePresetSetting,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SnoozePresetsRow } from "./SnoozePresetsSettings";

const snoozePresets: ReadonlyArray<SnoozePresetSetting> = [
  { kind: "after", minutes: 60 },
  { kind: "at", day: "tomorrow", time: "09:00" },
  { kind: "after", minutes: 3 * 24 * 60 },
];
const state = vi.hoisted(() => ({
  settings: null as unknown as UnifiedSettings,
  save: vi.fn<(patch: { snoozePresets: ReadonlyArray<SnoozePresetSetting> }) => void>(),
}));

function setup(presets = snoozePresets) {
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, snoozePresets: presets };
  state.save.mockReset();
}

vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => state.settings,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => state.save,
}));
vi.mock("./settingsLayout", () => ({
  SettingsRow: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingResetButton: () => null,
}));

it("says what is wrong with a time under its row and saves only a whole one", async () => {
  setup();
  await using screen = await render(<SnoozePresetsRow />);
  const time = screen.getByLabelText("Time");

  await time.fill("");
  await expect.element(time).not.toHaveAttribute("aria-invalid");
  // Tab would move on to the minutes of the same field.
  screen.getByRole("button", { name: "Remove snooze option 2" }).element().focus();
  await expect.element(time).toHaveAttribute("aria-invalid", "true");
  await expect.element(time).toHaveAccessibleDescription("Enter a time, such as 09:00.");
  expect(state.save).not.toHaveBeenCalled();

  await time.fill("10:30");
  await expect.element(time).not.toHaveAttribute("aria-invalid");
  expect(state.save.mock.lastCall?.[0].snoozePresets).toContainEqual({
    kind: "at",
    day: "tomorrow",
    time: "10:30",
  });
});

it("keeps the keyboard in the list while options come and go", async () => {
  setup();
  await using screen = await render(<SnoozePresetsRow />);

  screen.getByRole("button", { name: "Remove snooze option 3" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Remove snooze option 2" }))
    .toHaveFocus();
  expect(state.save.mock.lastCall?.[0].snoozePresets).toEqual(snoozePresets.slice(0, 2));

  screen.getByRole("button", { name: "Add option" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const added = screen.getByRole("group", { name: "Snooze option 3" });
  await expect.element(added.getByRole("combobox", { name: "When" })).toHaveFocus();
});

const choose = async (control: Locator, option: string) => {
  await userEvent.click(control);
  await userEvent.click(page.getByRole("option", { name: option, exact: true }));
};

// Rows are found by what they show, as their order follows the clock.
it("saves each row it changes and leaves the others", async () => {
  setup([
    { kind: "after", minutes: 7 },
    { kind: "after", minutes: 185 },
    { kind: "at", day: "tuesday", time: "10:05" },
    { kind: "at", day: "wednesday", time: "11:15" },
    { kind: "at", day: "thursday", time: "12:25" },
  ]);
  await using screen = await render(<SnoozePresetsRow />);
  const row = (name: "Amount" | "Time", value: string) => {
    const field = screen
      .getByLabelText(name, { exact: true })
      .elements()
      .find((element) => (element as HTMLInputElement).value === value)!;
    return page.elementLocator(field.closest<HTMLElement>(".mh-set-general-snooze-row")!);
  };
  const unit = (of: Locator) => of.getByRole("combobox", { name: "Unit" });
  const when = (of: Locator) => of.getByRole("combobox", { name: "When" });

  await choose(unit(row("Amount", "185")), "hours");
  await choose(when(row("Time", "10:05")), "In");
  await choose(when(row("Amount", "7")), "Friday");
  await choose(when(row("Time", "11:15")), "Saturday");
  await choose(when(row("Time", "12:25")), "Sunday");

  const saved = state.save.mock.calls.map(([patch]) => patch.snoozePresets);
  expect(saved.map((presets) => presets.length)).toEqual([5, 5, 5, 5, 5]);
  expect(saved.at(-1)).toEqual(
    expect.arrayContaining([
      { kind: "at", day: "friday", time: "09:00" },
      { kind: "after", minutes: 185 * 60 },
      { kind: "after", minutes: 60 },
      { kind: "at", day: "saturday", time: "11:15" },
      { kind: "at", day: "sunday", time: "12:25" },
    ]),
  );
});

it("keeps the duration of a row switched to a day and back, until the page is left", async () => {
  setup([{ kind: "after", minutes: 7 }]);
  const friday = { kind: "at", day: "friday", time: "09:00" } as const;
  const when = page.getByRole("combobox", { name: "When" });
  {
    await using _screen = await render(<SnoozePresetsRow />);
    await choose(when, "Friday");
    // A day has no minutes to store.
    expect(state.save).toHaveBeenLastCalledWith({ snoozePresets: [friday] }, expect.anything());
    await choose(when, "In");
    expect(state.save.mock.lastCall?.[0].snoozePresets).toEqual([{ kind: "after", minutes: 7 }]);
  }

  setup([friday]);
  await using _reopened = await render(<SnoozePresetsRow />);
  await choose(when, "In");
  expect(state.save.mock.lastCall?.[0].snoozePresets).toEqual([{ kind: "after", minutes: 60 }]);
});

it("says the options menus offer as a sentence", async () => {
  setup();
  await using screen = await render(<SnoozePresetsRow />);
  await expect
    .element(screen.getByText("Menus now offer In 1 hour, Tomorrow, In 3 days, and Indefinitely."))
    .toBeVisible();
});
