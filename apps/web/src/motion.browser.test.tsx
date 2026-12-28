import "./index.css";

import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";

import { render } from "../test/render";
import { PlanStateGlyph, type PlanState } from "./components/chat/PlanStateGlyph";
import { Button } from "./components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "./components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./components/ui/menu";
import { setAppearanceMode } from "./hooks/useTheme";
import { crossfadeWindow, playViewChange } from "./lib/motion";
import { THEME_APPEARANCE_MODE_STORAGE_KEY } from "./themePalette";

const root = document.documentElement;

async function reducedMotion(): Promise<AsyncDisposable> {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  return {
    [Symbol.asyncDispose]: async () => {
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    },
  };
}

/** Motion that cannot end while a test looks, so whatever works meanwhile did not wait for it. */
function endlessMotion(): Disposable {
  const names = ["quick", "base", "panel", "far", "size", "spring"].map(
    (name) => "--motion-" + name,
  );
  for (const name of names) root.style.setProperty(name, "600s");
  return {
    [Symbol.dispose]: () => {
      for (const name of names) root.style.removeProperty(name);
      for (const animation of document.getAnimations()) animation.finish();
    },
  };
}

it("answers the person while a menu is still arriving and still leaving", async () => {
  using _motion = endlessMotion();
  const chosen = vi.fn();
  const behind = vi.fn();
  await using screen = await render(
    <div className="grid gap-40">
      <Button onClick={behind}>Behind</Button>
      <Menu>
        <MenuTrigger render={<Button />}>Open</MenuTrigger>
        <MenuPopup side="top">
          <MenuItem onClick={chosen}>Rename</MenuItem>
        </MenuPopup>
      </Menu>
    </div>,
  );
  await screen.getByRole("button", { name: "Open" }).click();
  const item = screen.getByRole("menuitem", { name: "Rename" });
  await expect.element(item).toBeInTheDocument();
  const popupNow = () => document.querySelector<HTMLElement>('[data-slot="menu-popup"]')!;
  let popup = popupNow();
  await vi.waitFor(() => expect(popup.getAnimations().length).toBeGreaterThan(0));
  expect(Number(getComputedStyle(popup).opacity)).toBeLessThan(1);
  // A click of the mouse; one from the keyboard closes the menu without moving it at all.
  item.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(chosen).toHaveBeenCalledTimes(1);
  await expect.element(item).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open" }).click();
  await expect.element(item).toBeInTheDocument();
  popup = popupNow();
  await vi.waitFor(() => expect(popup.getAnimations().length).toBeGreaterThan(0));
  for (const animation of popup.getAnimations()) animation.finish();
  item.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  // Still on screen, and no longer in the way.
  await vi.waitFor(() => expect(popup.hasAttribute("data-ending-style")).toBe(true));
  expect(popup.isConnected).toBe(true);
  expect(getComputedStyle(popup).pointerEvents).toBe("none");
  const target = screen.getByRole("button", { name: "Behind" }).element().getBoundingClientRect();
  const hit = document.elementFromPoint(target.x + target.width / 2, target.y + target.height / 2);
  expect(hit?.closest("button")?.textContent).toBe("Behind");
});

it("takes a decision in a dialog that is arriving and gives back the window while it leaves", async () => {
  using _motion = endlessMotion();
  const approved = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <textarea aria-label="Message" />
        <Button onClick={() => setOpen(true)}>Ask</Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogPopup>
            <DialogTitle>Approve</DialogTitle>
            <Button
              onClick={() => {
                approved();
                setOpen(false);
              }}
            >
              Approve task
            </Button>
          </DialogPopup>
        </Dialog>
      </>
    );
  }
  await using screen = await render(<Harness />);
  await screen.getByRole("button", { name: "Ask" }).click();
  const button = screen.getByRole("button", { name: "Approve task" });
  await expect.element(button).toBeInTheDocument();
  const popup = document.querySelector<HTMLElement>('[data-slot="dialog-popup"]')!;
  await vi.waitFor(() => expect(popup.getAnimations().length).toBeGreaterThan(0));
  for (const animation of document.getAnimations()) animation.finish();
  button.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(approved).toHaveBeenCalledTimes(1);
  const message = screen.getByRole("textbox", { name: "Message" });
  await expect.element(message).toBeInTheDocument();
  const box = message.element().getBoundingClientRect();
  await vi.waitFor(() =>
    expect(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)).toBe(
      message.element(),
    ),
  );
  expect(popup.isConnected).toBe(true);
  (message.element() as HTMLTextAreaElement).focus();
  await page.getByRole("textbox", { name: "Message" }).fill("typed at once");
  await expect.element(message).toHaveValue("typed at once");
});

it("settles a state that changes on screen, and never one that was there to begin with", async () => {
  const glyph = () => document.querySelector("svg[data-mh-state] > g")!;
  const names = () =>
    glyph()
      .getAnimations({ subtree: true })
      .map((animation) => (animation as CSSAnimation).animationName);
  function Harness() {
    const [state, setState] = useState<PlanState>("needsReview");
    return (
      <>
        <PlanStateGlyph state={state} />
        <Button onClick={() => setState("accepted")}>Accept</Button>
        <Button onClick={() => setState("needsWork")}>Needs work</Button>
      </>
    );
  }
  using _motion = endlessMotion();
  await using screen = await render(<Harness />);
  expect(names()).toEqual([]);
  await screen.getByRole("button", { name: "Accept" }).click();
  // The new state is drawn at once; only its arrival moves.
  expect(document.querySelector("svg[data-mh-state]")!.getAttribute("data-mh-state")).toBe(
    "accepted",
  );
  expect(names()).toEqual(["mh-settle", "mh-draw"]);
  await using _media = await reducedMotion();
  await screen.getByRole("button", { name: "Needs work" }).click();
  expect(names()).toEqual(["mh-fade"]);
});

it("changes the theme as one cross-fade nobody has to wait for", async () => {
  const before = localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
  using _restore = {
    [Symbol.dispose]: () => {
      if (before === null) localStorage.removeItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
      else localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, before);
      root.classList.remove("dark");
    },
  };
  {
    using _motion = endlessMotion();
    expect(setAppearanceMode("light")).toBe(true);
    expect(setAppearanceMode("dark")).toBe(true);
    await vi.waitFor(() => expect(root.classList.contains("dark")).toBe(true));
    await vi.waitFor(() => expect(root.dataset.themeCrossfade).toBe(""));
    expect(getComputedStyle(root, "::view-transition").pointerEvents).toBe("none");
    // A change of mind is not queued behind the first one.
    expect(setAppearanceMode("light")).toBe(true);
    await vi.waitFor(() => expect(root.classList.contains("dark")).toBe(false));
  }
  await vi.waitFor(() => expect(root.dataset.themeCrossfade).toBeUndefined());
  await using _media = await reducedMotion();
  const change = vi.fn();
  crossfadeWindow(change);
  expect(change).toHaveBeenCalledTimes(1);
  expect(root.dataset.themeCrossfade).toBeUndefined();
});

it("fades a conversation in from half and leaves nothing behind on it", async () => {
  using _motion = endlessMotion();
  await using _screen = await render(<div data-testid="view">Conversation</div>);
  const view = page.getByTestId("view").element() as HTMLElement;
  playViewChange(view);
  const [change] = view.getAnimations();
  expect(change?.id).toBe("mh-view-change");
  expect(Number(getComputedStyle(view).opacity)).toBeGreaterThanOrEqual(0.5);
  change!.finish();
  expect(view.getAnimations()).toEqual([]);
  expect(view.getAttribute("style")).toBeNull();
});

it("repeats nothing smoothly: an endless animation steps, holds still, or is not drawn", () => {
  const endless: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        const { animationIterationCount, animationTimingFunction, animationName } = rule.style;
        if (animationIterationCount === "infinite" && rule.selectorText.startsWith(".mh-"))
          endless.push(animationName + " " + animationTimingFunction);
      }
      if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  expect(endless.length).toBeGreaterThan(0);
  for (const animation of endless) expect(animation).toContain("steps(");
});
