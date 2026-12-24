import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
} from "@t3tools/contracts";
import {
  FolderPlusIcon,
  HourglassIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  ScaleIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, memo, useId, useRef, useState, Fragment } from "react";
import { flushSync } from "react-dom";
import { msg, T, useGT, useMessages } from "gt-react";

import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { ADD_TO_MACHINE_LABEL_CLASS, type EnvironmentOption } from "./BranchToolbar.logic";
import {
  type AutoRouteStatus,
  type DraftLocation,
  type MachineBlock,
  resolveMachineBlock,
} from "./BranchToolbarLocation.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPinButton } from "./ProjectPinButton";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { environmentCatalog } from "../connection/catalog";
import { useEnvironments } from "../state/environments";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import type { AddProjectTarget } from "../hooks/useAddProjectTargets";
import { cn } from "~/lib/utils";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { MiddleTruncate } from "./ui/middle-truncate";
import { Radio, RadioGroup } from "./ui/radio-group";
import { stackedThreadToast, toastManager } from "./ui/toast";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectValue,
} from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

interface BranchToolbarEnvironmentSelectorProps {
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onAddToMachine?: (() => void) | undefined;
}

// Action values cannot collide with server-minted environment IDs.
const AUTO_VALUE = "action:auto";
const ADD_MACHINE_VALUE = "action:add-machine";
const environmentValue = (id: EnvironmentId) => `env:${id}`;

export const BranchToolbarEnvironmentSelector = memo(function BranchToolbarEnvironmentSelector({
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  environmentId,
  availableEnvironments,
  onEnvironmentChange,
  onAddToMachine,
}: BranchToolbarEnvironmentSelectorProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const composerFloatingLayerProps = useComposerMenuProps();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "composer.host");
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const orderedEnvironments = useOrderWhileOpen(
    availableEnvironments,
    (env) => env.environmentId,
    open,
  );
  const activeEnvironment =
    availableEnvironments.find((env) => env.environmentId === environmentId) ?? null;

  const environmentItems = [
    ...(onAutoEnvironment
      ? [{ value: AUTO_VALUE, label: autoEnvironmentLabel ?? gt`Auto balance` }]
      : []),
    ...orderedEnvironments.map((env) => ({
      value: environmentValue(env.environmentId),
      label: env.label,
    })),
    ...(onAddToMachine ? [{ value: ADD_MACHINE_VALUE, label: gt`Add to another machine` }] : []),
  ];

  // Match the xs control's height and padding: the composer strip has no min-height,
  // and its glass seam assumes that height even when this label is the only control.
  if (envLocked || (onEnvironmentChange === undefined && onAddToMachine === undefined)) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          className="size-3 shrink-0"
        />
        <ComposerContextLabel>
          <span dir={activeEnvironment ? textDirection(activeEnvironment.label) : undefined}>
            {activeEnvironment?.label ?? gt`Run on`}
          </span>
        </ComposerContextLabel>
      </span>
    );
    return (
      <SharedTooltipTrigger render={lockedRow} label={activeEnvironment?.label ?? gt`Run on`} />
    );
  }

  const triggerLabel = autoEnvironmentLabel ?? activeEnvironment?.label;
  return (
    <Select
      modal={false}
      open={open}
      onOpenChange={setOpen}
      value={autoEnvironmentLabel ? AUTO_VALUE : environmentValue(environmentId)}
      onValueChange={(value) => {
        if (value === ADD_MACHINE_VALUE) {
          onAddToMachine?.();
        } else if (value === AUTO_VALUE) {
          onAutoEnvironment?.();
        } else if (value?.startsWith("env:")) {
          onEnvironmentChange?.(value.slice(4) as EnvironmentId);
        }
      }}
      items={environmentItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 max-w-full"
            aria-label={gt`Run on`}
            data-composer-shortcut="composer.host"
            data-composer-context-control
          />
        }
        label={
          <>
            {autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {autoEnvironmentLabel ? (
          <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <EnvironmentMachineIcon
            kind={activeEnvironment?.machine ?? "server"}
            className="size-3 shrink-0"
          />
        )}
        <ComposerContextLabel>
          <span dir={triggerLabel ? textDirection(triggerLabel) : undefined}>
            <SelectValue />
          </span>
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...composerFloatingLayerProps}
      >
        <SelectGroup>
          <SelectGroupLabel>
            <T>Run on</T>
          </SelectGroupLabel>
          {onAutoEnvironment && (
            <SelectItem
              value={AUTO_VALUE}
              onClick={() => {
                if (autoEnvironmentLabel) onAutoEnvironment?.();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ScaleIcon className="size-3" aria-hidden="true" />
                {autoEnvironmentLabel ?? gt`Auto balance`}
              </span>
            </SelectItem>
          )}
          {orderedEnvironments.map((env, index) => {
            const showPinnedBreak = isPinnedSectionBoundary(
              orderedEnvironments,
              index,
              (candidate) => candidate.pinned === true,
            );
            return (
              <Fragment key={env.environmentId}>
                {showPinnedBreak ? <SelectSeparator /> : null}
                <SelectItem
                  value={environmentValue(env.environmentId)}
                  data-pin-item-id={env.environmentId}
                  disabled={
                    onEnvironmentChange === undefined && env.environmentId !== environmentId
                  }
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                    <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                      {env.label}
                    </span>
                    <ProjectPinButton
                      name={env.label}
                      pinned={env.pinned === true}
                      shortcutLabel={pinShortcutLabel}
                      onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                    />
                  </span>
                </SelectItem>
              </Fragment>
            );
          })}
          {onAddToMachine ? (
            <SelectItem value={ADD_MACHINE_VALUE}>
              <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                <PlusIcon aria-hidden="true" className="size-3" />
                <T>Add to another machine</T>
              </span>
            </SelectItem>
          ) : null}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
});

export interface MachineRow {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
  readonly block: MachineBlock | null;
  /** Why the machine cannot take the draft, in the connection's own words where it has them. */
  readonly reason: string | null;
  /** Switched off in this client, so reconnecting turns it back on. */
  readonly switchedOff: boolean;
}

/** Each machine's connection and access, read from the environment catalog and session grants. */
export function useMachineRows(options: readonly EnvironmentOption[]): {
  readonly rows: readonly MachineRow[];
  readonly rowOf: (id: EnvironmentId) => MachineRow;
} {
  const gt = useGT();
  const messages = useMessages();
  const { environments } = useEnvironments();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const byId = new Map(environments.map((environment) => [environment.environmentId, environment]));
  const toRow = (
    option: Pick<EnvironmentOption, "environmentId" | "label" | "machine">,
  ): MachineRow => {
    const environment = byId.get(option.environmentId);
    const block = resolveMachineBlock(
      environment
        ? {
            phase: environment.connection.phase,
            canOperate: operable.has(option.environmentId),
          }
        : undefined,
    );
    let reason: string | null = null;
    if (!environment) reason = gt`Removed from this app`;
    else if (block === "read-only") reason = gt`Read-only access`;
    else if (block !== null) {
      reason =
        environment.connection.phase === "available"
          ? gt`Not connected`
          : connectionStatusText(environment.connection, messages);
    }
    return {
      environmentId: option.environmentId,
      label: environment?.label ?? option.label,
      machine: option.machine,
      block,
      reason,
      switchedOff: environment?.entry.enabled === false,
    };
  };
  const rows = options.map(toRow);
  const rowOf = (id: EnvironmentId) =>
    rows.find((row) => row.environmentId === id) ??
    toRow({
      environmentId: id,
      label: byId.get(id)?.label ?? gt`The chosen machine`,
      machine: "server",
    });
  return { rows, rowOf };
}

/** Focuses the picker's checked machine, or its first choosable one. */
export function focusMachinePicker(root: HTMLElement | null) {
  const radios = Array.from(
    root?.querySelectorAll<HTMLElement>('[data-machine-picker] [role="radio"]') ?? [],
  ).filter(
    (radio) =>
      !radio.hasAttribute("data-disabled") && radio.getAttribute("aria-disabled") !== "true",
  );
  (radios.find((radio) => radio.getAttribute("aria-checked") === "true") ?? radios[0])?.focus();
}

function useReconnectMachine() {
  const messages = useMessages();
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });
  return async (row: MachineRow) => {
    // A retry does nothing while the machine is switched off.
    const result = row.switchedOff
      ? await setEnvironmentEnabled({ environmentId: row.environmentId, enabled: true })
      : await retryEnvironment(row.environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Could not reconnect environment")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            messages(msg("Failed to reconnect.")),
        }),
      );
    }
  };
}

const PICKER_ROW_CLASS =
  "flex min-h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent has-[[data-disabled]]:cursor-default has-[[data-disabled]]:hover:bg-transparent";

interface BranchToolbarMachineChoiceProps {
  readonly location: DraftLocation;
  readonly rows: readonly MachineRow[];
  /** The machine the draft is on now, which Send uses. */
  readonly current: MachineRow;
  /** The machine the line names: a switch in flight names its target. */
  readonly shown: MachineRow;
  readonly auto: AutoRouteStatus | null;
  readonly autoEnvironmentLabel?: string | undefined;
  readonly onAutoEnvironment?: (() => void) | undefined;
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
  readonly envLocked: boolean;
  readonly projectName: string | null;
  readonly projectPath: string | null;
  readonly branch: string | null;
  readonly addTargets: readonly AddProjectTarget[];
  readonly onAddToMachine: (environmentId: EnvironmentId) => void;
  readonly pickerOpen: boolean;
  readonly onPickerOpenChange: (open: boolean) => void;
  /** After a choice is applied, so typing can continue. */
  readonly onChosen?: (() => void) | undefined;
}

/**
 * Where an unsent draft runs: the machine Send would use with its project, branch and folder,
 * the reason it cannot take the work, and an explicit way to pick another. It never names a
 * project or branch from a machine other than the one Send would use.
 */
export function BranchToolbarMachineChoice({
  location,
  rows,
  current,
  shown,
  auto,
  autoEnvironmentLabel,
  onAutoEnvironment,
  onEnvironmentChange,
  envLocked,
  projectName,
  projectPath,
  branch,
  addTargets,
  onAddToMachine,
  pickerOpen,
  onPickerOpenChange,
  onChosen,
}: BranchToolbarMachineChoiceProps) {
  const gt = useGT();
  const uid = useId();
  const reconnect = useReconnectMachine();
  const changeRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLFormElement>(null);
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.host",
  );

  const canChange =
    !envLocked && (onEnvironmentChange !== undefined || onAutoEnvironment !== undefined);
  const canOpenPicker = canChange || (!envLocked && addTargets.length > 0);
  const currentValue = auto ? AUTO_VALUE : environmentValue(current.environmentId);
  const [pick, setPick] = useState(currentValue);
  // Each opening starts from where the draft runs now, however it was opened.
  const [seenOpen, setSeenOpen] = useState(pickerOpen);
  if (seenOpen !== pickerOpen) {
    setSeenOpen(pickerOpen);
    if (pickerOpen) setPick(currentValue);
  }

  const state = location.state;
  const attention = state === "lost" || state === "unresolved";
  const waiting = state === "switching" || state === "checking" || state === "connecting";
  const machineLabel =
    state === "checking"
      ? (autoEnvironmentLabel ?? gt`Checking machines…`)
      : state === "unresolved"
        ? (autoEnvironmentLabel ?? gt`Auto balance unavailable`)
        : shown.label;

  const pickRow =
    pick === AUTO_VALUE ? null : rows.find((row) => environmentValue(row.environmentId) === pick);
  const pickReason =
    pick === AUTO_VALUE
      ? onAutoEnvironment || pick === currentValue
        ? null
        : gt`Auto balance is off`
      : !pickRow
        ? gt`That machine is no longer listed`
        : pickRow.block !== null
          ? gt`${{ machine: pickRow.label }}: ${{ reason: pickRow.reason ?? "" }}`
          : !onEnvironmentChange && pick !== currentValue
            ? gt`This draft can't change machine`
            : null;
  const pickName = pick === AUTO_VALUE ? gt`Auto balance` : (pickRow?.label ?? "");
  const applyLabel =
    pick === currentValue
      ? gt`Keep ${{ machine: pickName }}`
      : pick === AUTO_VALUE
        ? gt`Use Auto balance`
        : gt`Run on ${{ machine: pickName }}`;

  const openPicker = () => {
    flushSync(() => onPickerOpenChange(true));
    focusMachinePicker(pickerRef.current);
  };
  const closePicker = () => {
    onPickerOpenChange(false);
    changeRef.current?.focus();
  };
  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pickReason !== null || !canOpenPicker) return;
    if (pick !== currentValue) {
      if (pick === AUTO_VALUE) onAutoEnvironment?.();
      else if (pickRow) onEnvironmentChange?.(pickRow.environmentId);
    }
    onPickerOpenChange(false);
    onChosen?.();
  };
  const onPickerKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closePicker();
  };

  const statusText =
    state === "switching"
      ? gt`Switching to ${{ machine: shown.label }}. Send waits until it's ready.`
      : state === "checking"
        ? gt`Checking machines. Send waits until one is chosen.`
        : state === "connecting"
          ? gt`Connecting to ${{ machine: shown.label }}. Send waits until it's ready.`
          : auto
            ? gt`Auto balance chose ${{ machine: shown.label }}`
            : gt`Runs on ${{ machine: shown.label }}`;
  const lostTitle =
    state === "unresolved"
      ? (autoEnvironmentLabel ?? gt`Auto balance unavailable`)
      : shown.block === "removed"
        ? gt`${{ machine: shown.label }} is no longer available`
        : shown.block === "read-only"
          ? gt`${{ machine: shown.label }} is read-only for you`
          : gt`${{ machine: shown.label }} went offline`;
  const autoDetail =
    auto === "resolved" && !waiting
      ? gt`Chose ${{ machine: current.label }}`
      : auto === "checking"
        ? gt`Checking machines…`
        : gt`Picks a connected machine`;
  const MachineGlyph = attention ? TriangleAlertIcon : waiting ? HourglassIcon : null;

  return (
    <div className="grid min-w-0 gap-1.5" data-draft-location={state}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className="inline-flex min-w-0 flex-wrap items-center gap-1.5"
          data-environment-id={location.shownEnvironmentId}
        >
          {auto ? (
            <Badge variant="chip-line">
              <ScaleIcon className="size-3" aria-hidden="true" />
              <T>Auto</T>
            </Badge>
          ) : null}
          <span
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground",
              attention && "text-warning-foreground",
              waiting && "text-muted-foreground",
            )}
          >
            {MachineGlyph ? (
              <MachineGlyph className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <EnvironmentMachineIcon kind={shown.machine} className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{machineLabel}</span>
          </span>
          {state === "ready" && projectName ? (
            <>
              <span className="text-muted-foreground" aria-hidden="true">
                ›
              </span>
              <span className="min-w-0 truncate">{projectName}</span>
            </>
          ) : null}
          {state === "ready" && branch ? (
            <>
              <span className="text-muted-foreground" aria-hidden="true">
                ›
              </span>
              <span className="min-w-0 truncate font-mono">{branch}</span>
            </>
          ) : null}
        </span>
        {envLocked ? (
          <span className="ms-auto inline-flex items-center gap-1 text-muted-foreground">
            <LockIcon className="size-3" aria-hidden="true" />
            <T>Fixed for this conversation</T>
          </span>
        ) : canOpenPicker ? (
          <span className="ms-auto">
            <SharedTooltipTrigger
              render={
                <Button
                  ref={changeRef}
                  type="button"
                  variant="outline"
                  size="compact"
                  aria-expanded={pickerOpen}
                  aria-controls={pickerOpen ? `${uid}-picker` : undefined}
                  data-composer-shortcut="composer.host"
                  onClick={() => (pickerOpen ? closePicker() : openPicker())}
                />
              }
              label={
                <>
                  <T>Run on</T>
                  {shortcutLabel ? ` · ${shortcutLabel}` : null}
                </>
              }
            >
              <T>Change machine</T>
            </SharedTooltipTrigger>
          </span>
        ) : null}
      </div>

      {state === "ready" && projectPath ? (
        <span className="min-w-0 font-mono text-muted-foreground">
          <MiddleTruncate value={projectPath} />
        </span>
      ) : null}
      {attention ? null : (
        <p
          role="status"
          aria-atomic="true"
          className={state === "ready" ? "sr-only" : "text-muted-foreground"}
        >
          {statusText}
        </p>
      )}

      {attention ? (
        <div
          role="alert"
          className="grid gap-1.5 rounded-md bg-warning/8 px-2.5 py-2 dark:bg-warning/16"
        >
          <p className="flex items-center gap-1.5 font-medium text-warning-foreground">
            <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {lostTitle}
          </p>
          <p className="text-foreground/80">
            {canChange
              ? gt`Your prompt stays. Choose where it runs before you send.`
              : gt`Your prompt stays. Reconnect to continue here.`}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {shown.block === "offline" ? (
              <Button
                type="button"
                variant="outline"
                size="compact"
                onClick={() => void reconnect(shown)}
              >
                <RefreshCwIcon aria-hidden="true" />
                {gt`Reconnect ${{ machine: shown.label }}`}
              </Button>
            ) : null}
            {location.alternatives.map((id) => {
              const row = rows.find((candidate) => candidate.environmentId === id);
              if (!row || !onEnvironmentChange) return null;
              return (
                <Button
                  key={id}
                  type="button"
                  variant="outline"
                  size="compact"
                  data-environment-id={id}
                  onClick={() => onEnvironmentChange(id)}
                >
                  <EnvironmentMachineIcon kind={row.machine} />
                  {state === "lost"
                    ? gt`Use ${{ machine: row.label }} instead`
                    : gt`Run on ${{ machine: row.label }}`}
                </Button>
              );
            })}
            {auto && onAutoEnvironment ? (
              <Button type="button" variant="ghost" size="compact" onClick={onAutoEnvironment}>
                <ScaleIcon aria-hidden="true" />
                <T>Check machines again</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {pickerOpen && canOpenPicker ? (
        <form
          ref={pickerRef}
          id={`${uid}-picker`}
          aria-labelledby={`${uid}-picker-label`}
          className="grid gap-2 rounded-lg border bg-popover p-2 text-foreground"
          data-machine-picker
          onSubmit={apply}
          onKeyDown={onPickerKeyDown}
        >
          <span id={`${uid}-picker-label`} className="font-medium text-muted-foreground">
            <T>Run on</T>
          </span>
          <RadioGroup
            aria-labelledby={`${uid}-picker-label`}
            value={pick}
            onValueChange={(value) => setPick(String(value))}
          >
            {onAutoEnvironment ? (
              <label className={PICKER_ROW_CLASS}>
                <Radio value={AUTO_VALUE} aria-describedby={`${uid}-auto`} />
                <ScaleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{gt`Auto balance`}</span>
                  <span id={`${uid}-auto`} className="block truncate text-muted-foreground">
                    {autoDetail}
                  </span>
                </span>
              </label>
            ) : null}
            {rows.map((row) => {
              const noteId = `${uid}-note-${row.environmentId}`;
              return (
                <div key={row.environmentId} className="grid min-w-0">
                  <label className={PICKER_ROW_CLASS} data-environment-id={row.environmentId}>
                    <Radio
                      value={environmentValue(row.environmentId)}
                      disabled={
                        row.block !== null ||
                        (!onEnvironmentChange && row.environmentId !== current.environmentId)
                      }
                      aria-describedby={noteId}
                    />
                    <EnvironmentMachineIcon
                      kind={row.machine}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{row.label}</span>
                    <Badge
                      id={noteId}
                      variant={
                        row.block === null
                          ? "ok"
                          : row.block === "connecting"
                            ? "chip"
                            : row.block === "offline"
                              ? "warning"
                              : "bad"
                      }
                    >
                      {row.reason ?? gt`Ready`}
                    </Badge>
                  </label>
                  {row.block === "offline" ? (
                    <span className="ps-7">
                      <Button
                        type="button"
                        variant="link"
                        size="compact"
                        onClick={() => void reconnect(row)}
                      >
                        {gt`Reconnect ${{ machine: row.label }}`}
                      </Button>
                    </span>
                  ) : null}
                </div>
              );
            })}
          </RadioGroup>
          {projectName && addTargets.length > 0 ? (
            <div className="grid justify-items-start gap-0.5 border-t pt-1.5">
              {addTargets.map((target) => (
                <Button
                  key={target.environmentId}
                  type="button"
                  variant="ghost-muted"
                  size="compact"
                  onClick={() => onAddToMachine(target.environmentId)}
                >
                  <FolderPlusIcon aria-hidden="true" />
                  {gt`Add ${{ project: projectName }} on ${{ machine: target.label }}`}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="submit"
              variant="outline"
              size="compact"
              disabled={pickReason !== null}
              aria-describedby={pickReason !== null ? `${uid}-why` : undefined}
            >
              {applyLabel}
            </Button>
            <Button type="button" variant="ghost" size="compact" onClick={closePicker}>
              <T>Cancel</T>
            </Button>
            {pickReason !== null ? (
              <span id={`${uid}-why`} className="text-muted-foreground">
                {pickReason}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
