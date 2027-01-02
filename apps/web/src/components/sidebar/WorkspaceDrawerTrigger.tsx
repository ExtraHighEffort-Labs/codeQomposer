import { useGT } from "gt-react";
import { MenuIcon } from "lucide-react";
import { createContext, use, useState, type ReactNode, type Ref } from "react";

import { Button } from "../ui/button";
import { useSidebar } from "../ui/sidebar";
import { useNeedsYou } from "./useNeedsYou";

const WorkspaceDrawer = createContext<{
  readonly hosted: boolean;
  readonly host: (trigger: HTMLElement | null) => (() => void) | undefined;
} | null>(null);

/** Lets a page header take over the phone button that the layout otherwise floats over the page. */
export function WorkspaceDrawerProvider({ children }: { children: ReactNode }) {
  const [hosts, setHosts] = useState(0);
  const [host] = useState(() => (trigger: HTMLElement | null) => {
    if (!trigger) return undefined;
    setHosts((count) => count + 1);
    return () => setHosts((count) => count - 1);
  });
  return <WorkspaceDrawer value={{ hosted: hosts > 0, host }}>{children}</WorkspaceDrawer>;
}

/** Opens the phone's Projects drawer and counts what waits for the person. */
function DrawerButton({ ref, size }: { ref?: Ref<HTMLElement>; size: "icon" | "icon-sm" }) {
  const gt = useGT();
  const { openMobile, setOpenMobile } = useSidebar();
  const needsYou = useNeedsYou();
  return (
    <span ref={ref} className="pointer-events-auto relative inline-flex shrink-0">
      <Button
        size={size}
        variant="outline"
        data-sidebar="trigger"
        data-conversations-trigger=""
        aria-haspopup="dialog"
        aria-expanded={openMobile}
        aria-label={gt`Open projects`}
        aria-description={needsYou.description}
        onClick={() => setOpenMobile(true)}
      >
        <MenuIcon aria-hidden />
      </Button>
      {needsYou.badge && (
        <b className="mh-count-you pointer-events-none absolute -end-1.5 -top-1.5" aria-hidden>
          {needsYou.badge}
        </b>
      )}
    </span>
  );
}

function PhoneOnly({ children }: { children: ReactNode }) {
  return useSidebar().isMobile ? children : null;
}

/**
 * For a page header, in its normal flow: the button for the phone's Projects drawer. Shows nothing
 * on desktop, where the layout has its own button, or in a pop-out window, which has no sidebar.
 */
export function WorkspaceDrawerTrigger() {
  const drawer = use(WorkspaceDrawer);
  if (!drawer) return null;
  return (
    <PhoneOnly>
      <DrawerButton ref={drawer.host} size="icon" />
    </PhoneOnly>
  );
}

/** Whether a page header on screen holds the drawer's button, so the layout floats none. */
export function useDrawerTriggerHosted() {
  return use(WorkspaceDrawer)?.hosted ?? false;
}

/** The layout's own copy, for pages whose header holds none. */
export function FloatingDrawerTrigger() {
  if (useDrawerTriggerHosted()) return null;
  return (
    <PhoneOnly>
      {/* Pages keep a fixed gap clear for it, which fits only the smaller size. */}
      <DrawerButton size="icon-sm" />
    </PhoneOnly>
  );
}
