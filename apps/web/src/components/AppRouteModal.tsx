import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { getCommandPaletteOpener } from "../commandPaletteStore";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../lib/workspaceFocus";
import { useCloseAppModal } from "./sidebar/mainAppLocation";
import { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { Kbd } from "./ui/kbd";
import { closeOpenPopups } from "./ui/open-popups";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

interface ModalStep {
  destination: string;
  goBack: () => void;
}

const ModalStepContext = createContext<{
  step: ModalStep | null;
  setStep: (step: ModalStep | null) => void;
} | null>(null);

/** While a detail page is visible, × and Escape return to its parent first. */
export function useAppRouteModalStep(destination: string | null, onBack: () => void) {
  const setStep = use(ModalStepContext)?.setStep;
  const goBack = useStableCallback(onBack);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the mounted page's dismissal with the surrounding dialog
  useLayoutEffect(() => {
    if (!setStep || destination === null) return;
    setStep({ destination, goBack });
    return () => setStep(null);
  }, [destination, goBack, setStep]);
}

/**
 * Surface for Settings and Usage over the page that opened them. `page` takes the whole
 * window and draws its own title bar. Keyboard guards exempt `[data-app-modal]` because
 * these pages own their shortcuts.
 */
export function AppRouteModal({
  label,
  presentation = "modal",
  actionsRef,
  children,
}: {
  label: string;
  presentation?: "modal" | "page";
  actionsRef?: RefObject<DialogPrimitive.Root.Actions | null>;
  children: ReactNode;
}) {
  const closeAppModal = useCloseAppModal();
  const [open, setOpen] = useState(true);
  const [step, setStep] = useState<ModalStep | null>(null);
  // Text selection that ends on the backdrop is not a dismissal.
  const backdropPressRef = useRef(false);
  const closeReasonRef = useRef<DialogPrimitive.Root.ChangeEventReason | null>(null);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, return focus to the opener only after a keyboard close (Esc, or a shortcut that
  // closes through `actionsRef`); after a pointer close it would paint a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(
    () =>
      getCommandPaletteOpener() ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null),
  );
  // Clear the native window controls (macOS traffic lights, the Windows and Linux caption
  // buttons). Below sm the modal fills the window and leaves that strip empty; above it the
  // 1.5rem and 2.5rem insets are shorter than the strip.
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- popups opened before a keyboard shortcut opened the modal would stay drawn above it
  useEffect(closeOpenPopups, []);
  // Leaving the page without closing (Navigation: Back) unmounts a focused field during a
  // commit, when React no longer delivers its blur, so commit-on-blur rows would drop what was
  // typed. Blur text fields before the navigation renders; other controls keep their focus.
  // Not onBeforeNavigate: the router skips it while a past redirect is still recorded.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router listener that blurs a field before navigation unmounts it
  useEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ pathChanged }) => {
        const focused = document.activeElement;
        if (pathChanged && focused?.matches("input, textarea, [contenteditable]")) {
          blurFocusedWithin(popupRef.current);
        }
      }),
    [router],
  );

  return (
    <DialogPrimitive.Root
      open={open}
      actionsRef={actionsRef}
      // Portaled layers outside this tree (toasts, Clerk, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        // Some IMEs cancel composition with an Escape that reports keyCode 229.
        if (
          eventDetails.reason === "escape-key" &&
          (eventDetails.event.isComposing || eventDetails.event.keyCode === 229)
        ) {
          return eventDetails.cancel();
        }
        // Editors and layers outside Base UI (Clerk's modals) can consume Escape first.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          (eventDetails.event.defaultPrevented ||
            (target !== document.body &&
              target instanceof Node &&
              !popupRef.current?.contains(target)))
        ) {
          return eventDetails.cancel();
        }
        // Closing unmounts a focused field without a blur, so commit-on-blur rows would
        // drop what was typed. Blur first so they commit.
        blurFocusedWithin(popupRef.current);
        if (eventDetails.reason === "escape-key" && step) {
          eventDetails.cancel();
          eventDetails.event.preventDefault();
          step.goBack();
          return;
        }
        closeReasonRef.current = eventDetails.reason;
        setOpen(false);
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) void closeAppModal();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop />
        <DialogPrimitive.Viewport
          style={
            {
              "--app-modal-titlebar-height": `${nativeTitlebarHeight}px`,
              "--app-modal-top-inset": `max(env(safe-area-inset-top), ${nativeTitlebarHeight}px)`,
              "--app-modal-sm-top": `max(1.5rem, ${nativeTitlebarHeight}px)`,
              "--app-modal-lg-top": `max(2.5rem, ${nativeTitlebarHeight}px)`,
            } as CSSProperties
          }
          // Electron hit-tests drag regions under the backdrop regardless of z-index; without
          // this, presses above the modal move the window instead of dismissing it.
          className={cn(
            "fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag]",
            presentation === "modal" &&
              "sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10 lg:pt-(--app-modal-lg-top)",
          )}
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          // A press released inside the popup still clicks the viewport, their common ancestor.
          onPointerUp={(event) => {
            if (event.target !== event.currentTarget) backdropPressRef.current = false;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) setOpen(false);
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={(closeType) => {
              const keyboardClose =
                closeType === "keyboard" || closeReasonRef.current === "imperative-action";
              if (!keyboardClose) return false;
              if (!opener?.isConnected || opener === document.body) {
                // Dismissing a popup on open can remove its focused control.
                requestWorkspaceContentFocus();
                return false;
              }
              if (!opener.closest("[inert]")) return opener;
              // The thread behind the modal stays inert until the route closes, so its area
              // takes focus once it is usable again.
              const area = opener.closest<HTMLElement>("[data-workspace-area]");
              if (area?.dataset.workspaceArea)
                requestWorkspaceFocus({ area: area.dataset.workspaceArea });
              return false;
            }}
            aria-label={label}
            data-slot="dialog-popup"
            data-app-modal=""
            className={cn(
              "relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]",
              presentation === "modal"
                ? "motion-dialog max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40"
                : "motion-page pt-safe pb-safe",
            )}
          >
            {/* The emptied strip still moves the window, as the titlebar it replaces does. */}
            {presentation === "modal" ? (
              <div
                aria-hidden
                className="absolute inset-x-0 top-0 hidden h-(--app-modal-titlebar-height) [-webkit-app-region:drag] max-sm:block"
              />
            ) : null}
            <ModalStepContext value={{ step, setStep }}>{children}</ModalStepContext>
            <GlobalVoiceInputIndicator />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function blurFocusedWithin(container: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && container?.contains(focused)) focused.blur();
}

/** Leaves the surface by name, where a page has room to say where it leads. */
export function AppRouteModalBack({ destination }: { destination?: string | undefined }) {
  const gt = useGT();
  const step = use(ModalStepContext)?.step;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <DialogPrimitive.Close
            render={<Button size="sm" variant="ghost-muted" />}
            aria-label={destination ? gt`Back to ${{ page: destination }}` : undefined}
          />
        }
        label={<span dir="auto">{destination}</span>}
        side="bottom"
        disabled={!destination}
      >
        <ArrowLeftIcon aria-hidden />
        {destination ? (
          <span className="truncate" dir="auto">
            {destination}
          </span>
        ) : (
          <T>Back</T>
        )}
      </SharedTooltipTrigger>
      {!step ? <Kbd>Esc</Kbd> : null}
    </>
  );
}

export function AppRouteModalClose() {
  const gt = useGT();
  const step = use(ModalStepContext)?.step;
  const label = step ? gt`Back to ${{ page: step.destination }}` : gt`Close`;
  return (
    <SharedTooltipTrigger
      render={
        step ? (
          <Button size="icon-sm" variant="ghost" aria-label={label} onClick={step.goBack} />
        ) : (
          <DialogPrimitive.Close
            aria-label={label}
            render={<Button size="icon-sm" variant="ghost" />}
          />
        )
      }
      label={
        step ? (
          <>
            {label} <Kbd>Esc</Kbd>
          </>
        ) : (
          <T>Close (Esc)</T>
        )
      }
      side="bottom"
    >
      <XIcon />
    </SharedTooltipTrigger>
  );
}
