import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import {
  CheckIcon,
  FolderGit2Icon,
  FolderGitIcon,
  FolderIcon,
  HistoryIcon,
  LockIcon,
} from "lucide-react";
import { memo, useId, type MouseEvent as ReactMouseEvent } from "react";
import { T, useGT, useMessages } from "gt-react";
import { PopoverClose } from "./ui/popover";

import {
  type CheckoutChoiceOption,
  resolveCheckoutChoice,
  resolveCheckoutChoiceAction,
  resolveCheckoutChoiceOptions,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  type EnvMode,
} from "./BranchToolbar.logic";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { PreviousWorktreeItemContent } from "./PreviousWorktreeItemContent";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectValue,
} from "./ui/select";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const PREVIOUS_WORKTREE_SELECT_VALUE = "previous-worktree";

interface BranchToolbarEnvModeSelectorProps {
  displayMode?: "toolbar" | "sheet";
  forceNewWorktree?: boolean;
  envLocked: boolean;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel?: string | null;
  previousWorktreeBranch?: string | null;
  onUsePreviousWorktree?: () => void;
  /** Sheet only: the folders each choice works in. */
  workspaceRoot?: string | null;
  previousWorktreePath?: string | null;
  /** Sheet only: leaves a reused worktree for the project checkout, clearing its path. */
  onUseProjectCheckout?: () => void;
}

export const BranchToolbarEnvModeSelector = memo(function BranchToolbarEnvModeSelector(
  props: BranchToolbarEnvModeSelectorProps,
) {
  return props.displayMode === "sheet" ? (
    <CheckoutChoiceSheet {...props} />
  ) : (
    <BranchToolbarEnvModeSelect {...props} />
  );
});

const CHECKOUT_CHOICE_ICONS = {
  local: FolderIcon,
  worktree: FolderGitIcon,
  previous: HistoryIcon,
  new: FolderGit2Icon,
} satisfies Record<CheckoutChoiceOption, unknown>;

function CheckoutChoiceSheet({
  forceNewWorktree = false,
  envLocked,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  onUsePreviousWorktree,
  workspaceRoot,
  previousWorktreePath,
  onUseProjectCheckout,
}: BranchToolbarEnvModeSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const uid = useId();
  const choice = resolveCheckoutChoice({
    forceNewWorktree,
    envLocked,
    effectiveEnvMode,
    activeWorktreePath,
  });
  const options = resolveCheckoutChoiceOptions({
    choice,
    hasPreviousWorktree: Boolean(previousWorktreeLabel && onUsePreviousWorktree),
    canLeaveWorktree: onUseProjectCheckout !== undefined,
  });
  const choose = (option: CheckoutChoiceOption) => {
    const action = resolveCheckoutChoiceAction(choice.kind, option);
    if (action === "projectCheckout") onUseProjectCheckout?.();
    else if (action === "localMode") onEnvModeChange("local");
    else if (action === "worktreeMode") onEnvModeChange("worktree");
    else if (action === "previousWorktree") onUsePreviousWorktree?.();
  };

  if (choice.lock) {
    return (
      <div className="s2-c05">
        <div className="s2-c05-option">
          <LockIcon aria-hidden="true" />
          <span>
            {choice.lock === "multi-model"
              ? gt`New worktree for each model`
              : resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)}
            <span className="s2-c05-path">
              {choice.lock === "multi-model"
                ? gt`One per model, created when you send.`
                : gt`Fixed for this conversation`}
            </span>
          </span>
        </div>
      </div>
    );
  }
  const names = {
    local: resolveCurrentWorkspaceLabel(null, m),
    worktree: resolveCurrentWorkspaceLabel(activeWorktreePath, m),
    previous: previousWorktreeLabel,
    new: resolveEnvModeLabel("worktree", m),
  };
  const paths = {
    local: workspaceRoot,
    worktree: activeWorktreePath,
    previous: previousWorktreePath,
    new: null,
  };
  return (
    <div className="s2-c05" role="group" aria-label={gt`Where this conversation works`}>
      {options.map((option) => {
        const Icon = CHECKOUT_CHOICE_ICONS[option];
        const path = paths[option];
        const selected = choice.kind === option;
        const detailId = `${uid}-${option}`;
        return (
          <PopoverClose
            key={option}
            render={<button type="button" className="s2-c05-option" />}
            aria-pressed={selected}
            aria-label={names[option] ?? undefined}
            aria-describedby={path || option === "new" ? detailId : undefined}
            onClick={() => choose(option)}
          >
            <Icon aria-hidden="true" />
            <span>
              {names[option]}
              {path ? (
                <code className="s2-c05-path" id={detailId} dir="ltr">
                  {path.split(/(?<=[/\\])/u).map((part, index, parts) => (
                    <span key={parts.slice(0, index + 1).join("")}>
                      {part}
                      <wbr />
                    </span>
                  ))}
                </code>
              ) : option === "new" ? (
                <span className="s2-c05-path" id={detailId}>
                  {gt`Created when you send.`}
                </span>
              ) : null}
            </span>
            {selected ? <CheckIcon aria-hidden="true" /> : null}
          </PopoverClose>
        );
      })}
    </div>
  );
}

function BranchToolbarEnvModeSelect({
  forceNewWorktree = false,
  envLocked,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  previousWorktreeBranch = null,
  onUsePreviousWorktree,
}: BranchToolbarEnvModeSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.workspace",
  );
  const showPreviousWorktree = Boolean(previousWorktreeLabel && onUsePreviousWorktree);
  const envModeItems = [
    {
      value: "local",
      label: resolveCurrentWorkspaceLabel(activeWorktreePath, m),
    },
    { value: "worktree", label: resolveEnvModeLabel("worktree", m) },
    ...(showPreviousWorktree && previousWorktreeLabel
      ? [{ value: PREVIOUS_WORKTREE_SELECT_VALUE, label: previousWorktreeLabel }]
      : []),
  ];

  const stopContextMenuMouseDown = (event: ReactMouseEvent) => {
    if (event.button !== 0 || event.ctrlKey) {
      event.stopPropagation();
    }
  };

  if (envLocked || forceNewWorktree) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        {activeWorktreePath ? (
          <FolderGitIcon className="size-3" />
        ) : effectiveEnvMode === "worktree" ? (
          <FolderGit2Icon className="size-3" />
        ) : (
          <FolderIcon className="size-3" />
        )}
        <ComposerContextLabel>
          <bdi dir="ltr">
            {forceNewWorktree
              ? resolveEnvModeLabel("worktree", m)
              : resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)}
          </bdi>
        </ComposerContextLabel>
      </span>
    );

    return (
      <SharedTooltipTrigger
        render={lockedRow}
        label={
          forceNewWorktree ? (
            gt`Each model starts in its own worktree.`
          ) : activeWorktreePath ? (
            <bdi dir="ltr">{activeWorktreePath}</bdi>
          ) : (
            resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)
          )
        }
      />
    );
  }

  return (
    <Select
      modal={false}
      value={effectiveEnvMode}
      onValueChange={(value: string | null) => {
        if (value === PREVIOUS_WORKTREE_SELECT_VALUE) {
          onUsePreviousWorktree?.();
          return;
        }
        onEnvModeChange(value as EnvMode);
      }}
      items={envModeItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 shrink"
            aria-label={gt`Workspace`}
            data-composer-shortcut="composer.workspace"
            data-composer-context-control
            onMouseDownCapture={stopContextMenuMouseDown}
          />
        }
        label={
          <>
            {effectiveEnvMode === "worktree"
              ? resolveEnvModeLabel("worktree", m)
              : resolveCurrentWorkspaceLabel(activeWorktreePath, m)}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {effectiveEnvMode === "worktree" ? (
          <FolderGit2Icon className="size-3" />
        ) : activeWorktreePath ? (
          <FolderGitIcon className="size-3" />
        ) : (
          <FolderIcon className="size-3" />
        )}
        <ComposerContextLabel>
          <SelectValue />
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        {...composerFloatingLayerProps}
        className={showPreviousWorktree ? "w-[min(21rem,calc(100vw-2rem))]" : undefined}
      >
        <SelectGroup>
          <SelectGroupLabel>
            <T>Workspace</T>
          </SelectGroupLabel>
          <SelectItem value="local">
            <span className="inline-flex items-center gap-1.5">
              {activeWorktreePath ? (
                <FolderGitIcon className="size-3" />
              ) : (
                <FolderIcon className="size-3" />
              )}
              {resolveCurrentWorkspaceLabel(activeWorktreePath, m)}
            </span>
          </SelectItem>
          <SelectItem value="worktree">
            <span className="inline-flex items-center gap-1.5">
              <FolderGit2Icon className="size-3" />
              {resolveEnvModeLabel("worktree", m)}
            </span>
          </SelectItem>
          {showPreviousWorktree && previousWorktreeLabel ? (
            <SelectItem value={PREVIOUS_WORKTREE_SELECT_VALUE}>
              <PreviousWorktreeItemContent branch={previousWorktreeBranch} />
            </SelectItem>
          ) : null}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
}
