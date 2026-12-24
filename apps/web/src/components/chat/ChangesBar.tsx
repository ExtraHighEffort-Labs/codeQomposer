import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ChevronRight,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  Moon,
  PanelsTopLeft,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { APP_BASE_NAME } from "../../branding";
import { openCommandPalette } from "../../commandPaletteBus";
import { useTheme } from "../../hooks/useTheme";
import { notifyThemeSaveFailure } from "../CommandPaletteThemeItems";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProjectMenu } from "../sidebar/ProjectMenu";
import { GuestShareIndicator } from "./GuestShareControls";

function subscribeFullscreen(update: () => void) {
  document.addEventListener("fullscreenchange", update);
  return () => document.removeEventListener("fullscreenchange", update);
}

function Action(props: {
  label: string;
  className: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={props.className}
            aria-label={props.label}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

export function ChangesBar(props: {
  tabs: { open: boolean; toggle: () => void };
  threadRef: ScopedThreadRef;
  title: string;
  project: EnvironmentProject | null;
  onNewThread: () => void;
  onPreview: (() => void) | undefined;
  onChat: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { resolvedTheme, setAppearanceMode } = useTheme();
  const dark = resolvedTheme === "dark";
  const fullscreen = useSyncExternalStore(
    subscribeFullscreen,
    () => !!document.fullscreenElement,
    () => false,
  );
  const fullscreenLabel = fullscreen ? gt`Exit full screen` : gt`Full screen`;
  return (
    <header className="cq-changes-bar drag-region">
      <strong>{APP_BASE_NAME}</strong>
      {props.project ? (
        <>
          <span className="cq-changes-slash" aria-hidden>
            /
          </span>
          <ProjectMenu
            project={props.project}
            name={props.project.isScratch ? gt`No project` : props.project.title}
            onNewThread={props.onNewThread}
            reviewTabs={{ ...props.tabs, close: props.onClose }}
          />
        </>
      ) : (
        <button
          type="button"
          aria-expanded={props.tabs.open}
          aria-label={gt`Workspace panel`}
          onClick={props.tabs.toggle}
        >
          <PanelsTopLeft size={16} aria-hidden />
        </button>
      )}
      <ChevronRight className="cq-changes-chevron" size={13} aria-hidden />
      <Action className="cq-changes-thread" onClick={props.onChat} label={props.title}>
        <bdi>{props.title}</bdi>
      </Action>
      <div className="cq-changes-actions">
        <GuestShareIndicator threadRef={props.threadRef} />
        <Action
          className="cq-changes-search"
          label={gt`Command palette`}
          onClick={() => openCommandPalette()}
        >
          <Search size={16} aria-hidden />
        </Action>
        <Action
          label={gt`Change appearance`}
          className="cq-changes-theme"
          onClick={() => {
            if (!setAppearanceMode(dark ? "light" : "dark")) notifyThemeSaveFailure(m);
          }}
        >
          {dark ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
        </Action>
        {props.onPreview && (
          <>
            <Action
              className="cq-changes-preview"
              label={gt`Open preview`}
              onClick={props.onPreview}
            >
              <Monitor size={16} aria-hidden />
              <span>{gt`Preview`}</span>
            </Action>
            <span className="cq-changes-rule" aria-hidden />
          </>
        )}
        <Action className="cq-changes-chat" label={gt`Back to chat`} onClick={props.onChat}>
          <MessageSquare size={16} aria-hidden />
          <span>{gt`Chat`}</span>
        </Action>
        {document.fullscreenEnabled && (
          <Action
            className="cq-changes-full"
            label={fullscreenLabel}
            onClick={() => {
              void (
                fullscreen
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen()
              ).catch(() =>
                toastManager.add({ type: "error", title: gt`Full screen is unavailable.` }),
              );
            }}
          >
            {fullscreen ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
          </Action>
        )}
        <Action className="cq-changes-close" label={gt`Close panel`} onClick={props.onClose}>
          <X size={16} aria-hidden />
        </Action>
      </div>
    </header>
  );
}
