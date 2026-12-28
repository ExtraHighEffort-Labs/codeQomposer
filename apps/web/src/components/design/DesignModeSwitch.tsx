import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  CodeXmlIcon,
  OrbitIcon,
  LockIcon,
  PencilLineIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { type Ref, use, useImperativeHandle } from "react";

import { ComposerControl, type ComposerControlSize } from "../chat/ComposerControl";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { type DesignStudio, DesignStudioContext } from "./designStudio";

interface ModeMenuProps {
  readonly size: ComposerControlSize;
  readonly tickets?: { selected: boolean; select: (active: boolean) => void } | undefined;
  readonly hidden: boolean;
  readonly cycleModeRef: Ref<() => boolean>;
  readonly shortcut: string | null;
}

/** Phones can leave Design, or a chat left in it could not reach the project from there. */
const offersDesign = (studio: DesignStudio) =>
  studio.mode === "design" || (studio.available && studio.viewOnly !== "device");

/** The mode the user chose for the next message. */
export function DesignModeSwitch({
  threadRef,
  ...props
}: ModeMenuProps & { readonly threadRef: ScopedThreadRef }) {
  const studio = use(DesignStudioContext);
  if (
    studio === null ||
    studio.viewOnly === "access" ||
    (!props.tickets && !offersDesign(studio)) ||
    scopedThreadKey(studio.threadRef) !== scopedThreadKey(threadRef)
  )
    return null;
  return <ModeMenu key={scopedThreadKey(threadRef)} studio={studio} {...props} />;
}

function ModeMenu({
  studio,
  tickets,
  size,
  hidden,
  cycleModeRef,
  shortcut,
}: ModeMenuProps & { readonly studio: DesignStudio }) {
  const gt = useGT();
  const [open, setOpen] = useComposerMenuState(hidden);
  const { mode, blocked, locked, protection, running, setMode } = studio;
  const comparable = studio.comparable !== false;
  const later =
    running !== null && running !== mode
      ? gt`Starts with your next message, after this turn.`
      : null;
  const selected = tickets?.selected && !studio.startingCode ? "tickets" : mode;
  const options = [
    {
      id: "code",
      icon: CodeXmlIcon,
      tint: "border-border bg-muted/50 text-foreground dark:text-foreground",
      label: gt({ context: "composer mode: change the project" })`Code`,
      refusal: locked,
      hint: gt`Edit files and run commands.`,
    },
    {
      id: "design",
      icon: PencilLineIcon,
      tint: "border-warning-foreground/35 bg-warning-foreground/10 text-warning-foreground hover:bg-warning-foreground/15 hover:text-warning-foreground dark:text-warning-foreground",
      label: gt({ context: "composer mode: change a prototype" })`Design`,
      refusal: locked ?? (mode === "design" ? null : blocked),
      hint:
        protection === "checked"
          ? comparable
            ? gt`UI sandbox with a file check after each turn.`
            : gt`UI sandbox without Git file checks.`
          : gt`UI sandbox with project files locked.`,
    },
    {
      id: "tickets",
      icon: OrbitIcon,
      tint: "border-info-foreground/35 bg-info-foreground/10 text-info-foreground hover:bg-info-foreground/15 hover:text-info-foreground dark:text-info-foreground",
      label: gt`Swarm`,
      refusal: locked,
      hint: gt`Plan work and coordinate subagents.`,
    },
  ] as const;
  const modes = options.filter(({ id }) => {
    if (id === "tickets") return !!tickets;
    return id !== "design" || offersDesign(studio);
  });
  const current = modes.find(({ id }) => id === selected)!;
  const Icon = current.icon;
  const description = locked ?? (later ? `${current.hint} ${later}` : current.hint);
  const choose = (next: string) => {
    if (next === selected || locked !== null) return;
    if (next === "tickets" && tickets) {
      setMode("code");
      tickets.select(true);
    } else if (next === "design" || next === "code") {
      if (next === "code" || !blocked) tickets?.select(false);
      setMode(next);
    }
  };
  const available = modes.filter(({ refusal }) => refusal === null);
  const cycle = () => {
    if (available.length < 2) {
      const reason = locked ?? blocked;
      if (reason === null) return false;
      toastManager.add({ type: "info", title: reason });
    } else {
      const next = available[available.indexOf(current) + 1] ?? available[0]!;
      choose(next.id);
    }
    return true;
  };
  useImperativeHandle(hidden ? null : cycleModeRef, () => cycle);
  const label = gt`Composer mode`;
  return (
    <div data-composer-design-mode={mode} className="flex shrink-0 items-center gap-0.5">
      <Menu open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          label={description}
          disabled={open}
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  size={size}
                  data-mode={selected}
                  aria-label={gt`Composer mode: ${{ mode: current.label }}`}
                  aria-description={description}
                  className={`gap-1 rounded-lg px-2 text-xs font-medium sm:text-xs ${current.tint}`}
                />
              }
            />
          }
        >
          <Icon aria-hidden="true" className="size-3.5 text-current" />
          <span aria-live="polite" data-composer-mode-label="">
            {current.label}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className="mh-mode-chevron size-3 text-current opacity-75"
          />
        </SharedTooltipTrigger>
        <MenuPopup side="top" align="start" aria-label={label} {...composerFloatingLayerProps}>
          <div className="w-80 max-w-[calc(100vw-3rem)]">
            {locked ? <p className="px-2 py-1 text-xs text-warning-foreground">{locked}</p> : null}
            <MenuRadioGroup aria-label={label} value={selected} onValueChange={choose}>
              {modes.map(({ id, label, refusal, hint }) => {
                const reason = locked ? hint : id === selected ? description : (refusal ?? hint);
                return (
                  <MenuRadioItem
                    key={id}
                    value={id}
                    label={label}
                    aria-label={label}
                    aria-description={locked ?? reason}
                    disabled={refusal !== null}
                    closeOnClick
                  >
                    <span className="flex items-start gap-2 py-1">
                      <span className="mt-0.5 w-3.5 shrink-0 text-success-foreground">
                        <MenuRadioItemIndicator />
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium">{label}</span>
                        <span className="text-xs text-muted-foreground">{reason}</span>
                      </span>
                    </span>
                  </MenuRadioItem>
                );
              })}
            </MenuRadioGroup>
            {shortcut && available.length > 1 ? (
              <>
                <MenuSeparator />
                <div className="flex flex-wrap items-center gap-1 px-2 py-1 text-xs text-muted-foreground">
                  {gt`Cycle modes`}
                  <MenuShortcut>{shortcut}</MenuShortcut>
                </div>
              </>
            ) : null}
          </div>
        </MenuPopup>
      </Menu>
      {mode === "design" && protection ? (
        <DesignProtection
          protection={protection}
          comparable={comparable}
          detail={studio.protectionDetail ?? null}
          size={size}
        />
      ) : null}
    </div>
  );
}

/** How the project is kept unchanged. Its own button, so it can be read by touch and keyboard. */
function DesignProtection({
  protection,
  comparable,
  detail,
  size,
}: {
  readonly protection: "enforced" | "checked";
  readonly comparable: boolean;
  readonly detail: string | null;
  readonly size: ComposerControlSize;
}) {
  const gt = useGT();
  const checked = protection === "checked";
  const title = !checked
    ? gt`Project locked`
    : comparable
      ? gt`Checked after each turn`
      : gt`Can't be checked: no Git`;
  const Icon = !checked ? LockIcon : comparable ? ShieldCheckIcon : ShieldAlertIcon;
  return (
    <Popover>
      <PopoverTrigger openOnHover render={<ComposerControl size={size} aria-label={title} />}>
        <Icon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="sm" padding="compact" aria-label={title}>
        <div className="flex flex-col gap-1 text-xs">
          <p className="font-medium text-foreground">{title}</p>
          <p className="text-muted-foreground">
            {!checked
              ? gt`The agent can read your project. Its file and shell tools can't change it while designing.`
              : comparable
                ? gt`This agent can't be fully locked. codeQomposer refuses its file changes, compares the project's Git files after each turn and tells you if anything changed.`
                : gt`This agent can't be fully locked. codeQomposer refuses its file changes, but this folder has no Git, so it can't compare the files after a turn or tell you if anything changed.`}
          </p>
          {checked && detail ? <p className="text-muted-foreground">{detail}</p> : null}
          <p className="text-muted-foreground">
            {checked
              ? gt`External MCP tools run outside the project lock. Check the tool and its inputs before approving a call.`
              : gt`External MCP servers run outside this lock. The gateway only lets the agent call tools the server marks as read-only.`}
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
