import { pwaBadgeCount } from "@t3tools/client-runtime/state/pwa";
import { useGT } from "gt-react";
import { DownloadIcon, EllipsisVerticalIcon, ShareIcon, SquarePlusIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { subscribeRenderedAppearance, syncBrowserChromeTheme } from "~/hooks/useTheme";
import { useAllEnvironmentShellsBootstrapped, useQuietThreadShells } from "~/state/entities";
import { usePendingDecisionCount } from "../sidebar/SidebarAttentionBlock";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { readInstallMode, requestInstall, subscribeInstallMode } from "./installPrompt";

/** Installs the app, or shows how to. Renders nothing where the app is installed or cannot be. */
export function InstallAppButton() {
  const gt = useGT();
  const mode = useSyncExternalStore(subscribeInstallMode, readInstallMode, () => "hidden" as const);
  const [stepsOpen, setStepsOpen] = useState(false);
  if (mode === "hidden") return null;

  const install = async () => {
    if (!(await requestInstall())) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Installing codeQomposer`,
        description: gt`Open it from your Home Screen or app list. You can uninstall it there at any time.`,
      }),
    );
  };

  return (
    <>
      <Button
        size="sm-touch"
        aria-haspopup={mode === "prompt" ? undefined : "dialog"}
        onClick={() => {
          if (mode === "prompt") void install();
          else setStepsOpen(true);
        }}
      >
        <DownloadIcon aria-hidden />
        {gt`Install app`}
      </Button>
      <Dialog open={stepsOpen && mode !== "prompt"} onOpenChange={setStepsOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {mode === "ios-steps"
                ? gt`Add codeQomposer to your Home Screen`
                : gt`Install codeQomposer`}
            </DialogTitle>
            <DialogDescription>
              {gt`codeQomposer then opens full screen, without the browser’s address bar. You can remove it at any time, like any other app.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {mode === "ios-steps" ? (
              <ol className="list-decimal space-y-3 ps-5 text-sm">
                <li>
                  {gt`Tap Share in your browser’s toolbar. Some versions of Safari keep it under More (•••).`}{" "}
                  <ShareIcon aria-hidden className="inline size-4 align-text-bottom" />
                </li>
                <li>
                  {gt`Scroll down and choose Add to Home Screen.`}{" "}
                  <SquarePlusIcon aria-hidden className="inline size-4 align-text-bottom" />
                </li>
                <li>
                  {gt`Tap Add, then open codeQomposer from your Home Screen. It may ask you to pair again the first time.`}
                </li>
              </ol>
            ) : (
              <ol className="list-decimal space-y-3 ps-5 text-sm">
                <li>
                  {gt`Open your browser’s menu.`}{" "}
                  <EllipsisVerticalIcon aria-hidden className="inline size-4 align-text-bottom" />
                </li>
                <li>
                  {gt`Choose Install app or Add to Home screen. Some browsers keep it in a submenu.`}
                </li>
                <li>{gt`Confirm, then open codeQomposer from your Home Screen or app list.`}</li>
              </ol>
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              {gt({ context: "button, closes the dialog" })`Done`}
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function writeAppBadge(count: number) {
  const written = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge();
  // iOS refuses until notifications are allowed.
  void written.catch(() => undefined);
}

function AppBadge() {
  const count = pwaBadgeCount({
    waiting: usePendingDecisionCount(useQuietThreadShells()),
    threadsListed: useAllEnvironmentShellsBootstrapped(),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the Needs you count onto the installed app's icon
  useEffect(() => {
    if (count !== null) writeAppBadge(count);
  }, [count]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- signing out unmounts this, and the count must not stay on the icon
  useEffect(() => () => writeAppBadge(0), []);
  return null;
}

/** Keeps the installed app in step with the page. Mount once, under the router, while signed in. */
export function PwaIntegration() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- theme editor previews switch day and night without the theme's own browser bar sync
  useEffect(() => subscribeRenderedAppearance(syncBrowserChromeTheme), []);
  // The desktop app badges its own icon through its bridge.
  return !isElectron && "setAppBadge" in navigator ? <AppBadge /> : null;
}
