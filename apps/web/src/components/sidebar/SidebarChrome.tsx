import { useAtomValue } from "@effect/atom-react";
import { resolveWorkspaceTab } from "@t3tools/client-runtime/state/workspaceNavigation";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useLocation } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MoonIcon,
  Settings2Icon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { memo, type ReactNode } from "react";
import { APP_BASE_NAME } from "../../branding";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useTheme } from "../../hooks/useTheme";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { notifyThemeSaveFailure } from "../CommandPaletteThemeItems";
import { HarnessMark } from "../HarnessMark";
import { InstallAppButton } from "../pwa/InstallAppButton";
import {
  resolveEnvironmentIdentificationPillLabel,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
  useSidebarStageBackdropVariant,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarAccountUsage } from "./SidebarAccountUsage";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { useSidebarDestinations } from "./useSidebarDestinations";
import { useWorkspaceNavigation } from "./useWorkspaceNavigation";
import "./PostcardChrome.css";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const go = useWorkspaceNavigation();
  const onHome = useLocation({ select: (location) => resolveWorkspaceTab(location) === "home" });
  const stageLabel = useEnvironmentStageLabel();
  const mode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdrop = useSidebarStageBackdropVariant(mode);
  const artwork = mode === "nightly-artwork" || mode === "dev-artwork" ? backdrop : null;
  const pill =
    mode === "pill" || (mode === "artwork" && backdrop !== null)
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  return (
    <header
      className="cq-library-head"
      data-postcard-chrome="head"
      data-stage={artwork ?? undefined}
    >
      {artwork && <SidebarStageBackdrop variant={artwork} />}
      <div
        className={cn("cq-library-bar", isElectron && "drag-region")}
        data-window-buttons={isElectron && isMacPlatform(navigator.platform) ? "" : undefined}
      >
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-chrome-home=""
              aria-current={onHome ? "page" : undefined}
              onClick={() => {
                if (!onHome) go("landing");
                else if (isMobile) setOpenMobile(false);
              }}
            />
          }
          label={gt`Home`}
          side="bottom"
        >
          <HarnessMark />
          <span className="truncate">{APP_BASE_NAME}</span>
          <span className="sr-only">{gt`Home`}</span>
        </SharedTooltipTrigger>
        {pill && (
          <Badge data-environment-identification="pill" size="sm" variant="secondary">
            {pill}
          </Badge>
        )}
        {isElectron && (
          <div className="cq-library-history">
            <HistoryNavigationButton direction="back" onBackdrop={artwork !== null} />
            <HistoryNavigationButton direction="forward" onBackdrop={artwork !== null} />
          </div>
        )}
        {isMobile && (
          <button
            type="button"
            className="cq-library-icon"
            onClick={() => setOpenMobile(false)}
            aria-label={gt`Close sidebar`}
          >
            <XIcon aria-hidden />
          </button>
        )}
      </div>
    </header>
  );
});

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-xs"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} size="icon" onClick={onClick}>
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

function SidebarUtilityMenu() {
  const gt = useGT();
  const m = useMessages();
  const destinations = useSidebarDestinations();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const [hiddenEntries] = useHiddenNavigationEntries();
  const { resolvedTheme, setAppearanceMode } = useTheme();
  const dark = resolvedTheme === "dark";
  return (
    <div className="mh-side-nav">
      {!hiddenEntries.includes("usage") && (
        <SidebarAccountUsage onOpenUsage={destinations.openUsage} />
      )}
      <SidebarMenu className="min-w-max flex-1 flex-row items-center justify-end">
        <SidebarUpdatePill />
        <SidebarHostPressureWarning />
        <SidebarUtilityItem
          icon={dark ? <SunIcon /> : <MoonIcon />}
          label={gt`Appearance`}
          onClick={() => {
            if (!setAppearanceMode(dark ? "light" : "dark")) notifyThemeSaveFailure(m);
          }}
        />
        <SidebarUtilityItem
          icon={
            <>
              <Settings2Icon />
              {hasMcpFailures ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                />
              ) : null}
            </>
          }
          label={gt`Settings`}
          onClick={destinations.openSettings}
        />
      </SidebarMenu>
    </div>
  );
}

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const { isMobile } = useSidebarMobile();
  return (
    <div className="mh-side-foot" data-postcard-chrome="foot">
      <SidebarFooter className="@container">
        <SidebarThreadUndoNotice />
        <div className="flex flex-col gap-2 [--sidebar-row-content-inset:0px] [&:not(:has(button,[role=alert]))]:hidden">
          <SidebarProviderUpdatePill />
          <SidebarUpdateArchitectureWarning />
        </div>
        {isMobile && <InstallAppButton />}
        <div className={cn(isElectron && "drag-region")}>
          <SidebarUtilityMenu />
        </div>
      </SidebarFooter>
    </div>
  );
});
