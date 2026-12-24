import { T } from "gt-react";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import { createContext, type ReactNode, use, useId, useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";
import "./PreferenceSection.css";

function useSectionOpen(targetIds: readonly string[], defaultOpen = false) {
  const target = useSettingsSearchTargetId();
  const [previousTarget, setPreviousTarget] = useState<string | null>(null);
  const [open, setOpen] = useState(defaultOpen && target === null);
  if (previousTarget !== target) {
    setPreviousTarget(target);
    if (target !== null && targetIds.includes(target)) setOpen(true);
  }
  return { open, onOpenChange: setOpen };
}

export function PreferenceSection({
  id,
  title,
  summary,
  icon: Icon,
  targetIds = [],
  defaultOpen,
  onDemand = false,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly icon: LucideIcon;
  readonly targetIds?: readonly string[];
  readonly defaultOpen?: boolean;
  readonly onDemand?: boolean;
  readonly children: ReactNode;
}) {
  const { open, onOpenChange } = useSectionOpen([id, ...targetIds], defaultOpen);
  const target = useSettingsSearchTarget<HTMLButtonElement>(id);
  const summaryId = useId();
  const panelId = useId();
  return (
    <div data-cq-preference="">
      <h2>
        <button
          type="button"
          className="cursor-pointer"
          id={id}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onOpenChange(!open)}
          ref={target}
          aria-label={title}
          aria-describedby={summaryId}
          data-cq-preference-toggle=""
        >
          <ChevronRightIcon aria-hidden />
          <span data-cq-preference-icon="">
            <Icon aria-hidden />
          </span>
          <span data-cq-preference-label="">
            <span>{title}</span>
            <span id={summaryId}>{summary}</span>
          </span>
        </button>
      </h2>
      <div
        id={panelId}
        hidden={!open}
        className="overflow-hidden"
        ref={(panel) => {
          // Keep native Find in Page without measuring animations on every closed section.
          if (!panel || open || onDemand) return;
          const reveal = () => onOpenChange(true);
          panel.setAttribute("hidden", "until-found");
          panel.addEventListener("beforematch", reveal);
          return () => panel.removeEventListener("beforematch", reveal);
        }}
      >
        {(!onDemand || open) && (
          <SettingsGroup data-cq-preference-body="">{children}</SettingsGroup>
        )}
      </div>
    </div>
  );
}

const AdvancedSettingsOpenContext = createContext(true);

/** False inside a collapsed fold that keeps its rows mounted, so a row can pause background work. */
export const useAdvancedSettingsOpen = () => use(AdvancedSettingsOpenContext);

/**
 * Folds power-user rows at the end of a section. `targetIds` names the search targets inside, so a
 * search jump opens the fold before its row mounts.
 */
export function AdvancedSettings({
  targetIds,
  keepsState = false,
  children,
}: {
  readonly targetIds: ReadonlyArray<string>;
  /** Keeps the rows mounted once opened, for a fold holding work in progress such as a recording. */
  readonly keepsState?: boolean;
  readonly children: ReactNode;
}) {
  const state = useSectionOpen(targetIds);
  const [opened, setOpened] = useState(false);
  if (state.open && !opened) setOpened(true);
  return (
    <Collapsible {...state}>
      <CollapsibleTrigger render={<button type="button" className="mh-set-fold" />}>
        <ChevronRightIcon aria-hidden />
        <T>Advanced</T>
      </CollapsibleTrigger>
      <CollapsiblePanel keepMounted={keepsState && opened}>
        <SettingsGroup className="mh-set-indent">
          <AdvancedSettingsOpenContext value={state.open}>{children}</AdvancedSettingsOpenContext>
        </SettingsGroup>
      </CollapsiblePanel>
    </Collapsible>
  );
}
