import { expect } from "e2e";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import { APP_DIR, T3_HOME } from "../e2e.config.ts";
import { ScenarioError } from "./shell.ts";
import { runPromise, test, WEB } from "./t3.ts";

const serverState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.join(T3_HOME, "userdata/server-runtime.json"));
});

/** A saved source file restarts the dev server, as an update restarts an installed one. */
const restartServer = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const before = yield* serverState;
  const now = DateTime.toDateUtc(yield* DateTime.now);
  yield* fs.utimes(path.join(APP_DIR, "apps/server/src/bin.ts"), now, now);
  yield* serverState.pipe(
    Effect.filterOrFail(
      (state) => state !== before,
      () => new ScenarioError({ message: "The server has not restarted yet." }),
    ),
    Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 200 }),
  );
});

test(
  "A picked result keeps its page versions through a server restart and its first answer applies",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const workspace = await t3.project("demo");
    await t3.open();
    await screen.getByRole("button", "New chat").first().tap();

    await screen.getByRole("button", "Showcase", { exact: false }).first().tap();
    await browser.keyboard.type("Page demo, warm");
    await browser.keyboard.press("Enter");
    await screen.getByRole("button", "Compare models").tap();
    await screen.getByPlaceholder("Search by model", { exact: false }).fill("Page demo, cool");
    await browser.keyboard.press("Enter");
    await screen.getByRole("button", "Use both").tap();
    const composer = screen.getByRole("textbox").first();
    await composer.fill("Make a one-page site for my coffee cart");
    await composer.press("Enter");

    await screen.getByRole("button", "Compare results").first().tap();
    const results = screen.getByRole("dialog", "Compare results");
    const pick = results.getByRole("button", "Pick", { exact: false }).first();
    await expect(pick).toBeEnabled({ timeout: 40_000 });
    await pick.tap();
    await app.screenshot("picked");
    await results.getByRole("button", "Continue with this result", { exact: false }).tap();

    // Left while the comparison was still saving its page, the chat saves it instead.
    await expect(screen.getByRole("button", "View Version 1")).toBeVisible({ timeout: 40_000 });
    await app.screenshot("version-1");
    await composer.fill("Make the button green and put the hours above it");
    await composer.press("Enter");
    await expect(screen.getByRole("button", "View Version 2")).toBeVisible({ timeout: 40_000 });
    await app.screenshot("version-2");

    await composer.fill("Keep this unsent note");
    await screen.getByRole("button", "Compare changes").first().tap();
    const versions = screen.getByRole("dialog", "Compare site versions");
    await expect(versions).toBeVisible();
    await app.screenshot("compare-versions");
    await runPromise(restartServer);
    await app.screenshot("restarting");
    await expect(screen.getByText("is back online", { exact: false }).first()).toBeVisible({
      timeout: 40_000,
    });
    await app.screenshot("after-restart");
    await expect(versions).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("button", "View Version 2")).toBeVisible();
    await expect(composer).toContainText("Keep this unsent note");
    await app.screenshot("draft-kept");

    await screen.getByRole("button", "Compare results").last().tap();
    await results.getByRole("button", "Use this result", { exact: false }).tap();
    await app.screenshot("review");
    await results.getByRole("button", "Apply 1 file to main").tap({ timeout: 40_000 });
    await expect(results.getByText("Applied 1 file to main", { exact: false })).toBeVisible();
    await app.screenshot("applied");
    const page = await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        return yield* fs.readFileString(path.join(workspace, "index.html"));
      }),
    );
    expect(page).toContain("Coffee on the corner");
    expect(page).not.toContain("#2f7d4f");
  },
);
