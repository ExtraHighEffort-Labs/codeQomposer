import {
  DEFAULT_SERVER_SETTINGS,
  type StorageCleanupReport,
  type StorageCleanupSettings,
  type WorktreeCleanupRules,
  type WorktreeKeepWhen,
} from "@t3tools/contracts";
import { isHostPath, resolvePastedPath } from "@t3tools/shared/path";
import { MonitorIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { useId, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  atomCommandFailureMessage,
} from "@t3tools/client-runtime/state/runtime";
import { formatBytes } from "../../lib/formatBytes";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useDebouncedValue } from "../../state/queries";
import { AnimatedHeight } from "../AnimatedHeight";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { getMessages, mSource, msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import type { MessageResolver } from "../../i18n/messages";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { DatabaseStorageNotice } from "./DatabaseStorageNotice";
import { AdvancedSettings } from "./AdvancedSettings";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useClearScopedSettings,
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import {
  activeRemovalRules,
  cleanupChanges,
  cleanupRulesPatch,
  rulesAfterSave,
  widenedRules,
  worktreeRulesOf,
  worktreesOnDisk,
  WORKTREE_RULE_KEYS,
  type CleanupDraft,
  type ProjectCleanupMode,
  type WorktreeRuleKey,
} from "./StorageSettings.logic";

/** Whether every connected environment can be told where its worktrees go. */
export function useCanSetWorktreesDirectory() {
  const { connectedEnvironments } = useSettingsScope();
  return connectedEnvironments.every(
    (environment) => environment.serverConfig?.environment.capabilities.worktreesDirectory === true,
  );
}

export function WorktreesDirectoryRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["worktreesDirectory"]);
  const scopeKey = targets.map((target) => target.environmentId).join(",");
  // Outlives the field, which remounts when an optimistic save is rolled back.
  const [refused, setRefused] = useState<{ scopeKey: string; path: string } | null>(null);
  const where = mixed
    ? gt`the folders they used before`
    : settings.worktreesDirectory || gt`the codeQomposer home folder`;

  return (
    <SettingsRow
      {...setting("storage-worktrees-location")}
      description={gt`Where new worktrees go, on any drive. Leave it empty for the codeQomposer home folder. Worktrees you already have stay where they are.`}
      serverScoped
      settingKeys={["worktreesDirectory"]}
      status={
        refused?.scopeKey === scopeKey ? (
          <span role="status" className="s2-c09-refused">
            {gt`Not saved: ${{ path: refused.path || gt`the default folder` }}. New worktrees still go to ${{ where }}.`}
          </span>
        ) : !mixed && settings.worktreesDirectory === "" ? (
          gt`Using the codeQomposer home folder.`
        ) : undefined
      }
      resetAction={
        mixed || settings.worktreesDirectory !== "" ? (
          <SettingResetButton
            ariaLabel={gt`Reset worktree location to default`}
            onClick={() => updateSettings({ worktreesDirectory: "" })}
          />
        ) : null
      }
      control={
        <WorktreesDirectoryField
          key={`${scopeKey}:${mixed}:${settings.worktreesDirectory}`}
          saved={settings.worktreesDirectory}
          mixed={mixed}
          onEdit={() => setRefused(null)}
          onSave={(worktreesDirectory) => {
            setRefused(null);
            updateSettings(
              { worktreesDirectory },
              { onFailed: () => setRefused({ scopeKey, path: worktreesDirectory }) },
            );
          }}
        />
      }
    />
  );
}

// What a server takes: a full path on any platform, or one under ~, but never a whole drive.
const isWorktreesDirectory = (value: string) =>
  value === "" || value === "~" || (isHostPath(value) && !/^(?:[a-z]:)?[\\/]*$/i.test(value));

function WorktreesDirectoryField({
  saved,
  mixed,
  onEdit,
  onSave,
}: {
  saved: string;
  mixed: boolean;
  onEdit: () => void;
  onSave: (directory: string) => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const edited = useRef(false);
  const draft = useRef("");
  const [invalid, setInvalid] = useState(false);
  const commit = (input: HTMLInputElement) => {
    if (!edited.current) return;
    const value = input.value.trim();
    if (!isWorktreesDirectory(value)) {
      setInvalid(true);
      return;
    }
    edited.current = false;
    if (mixed || value !== saved) onSave(value);
  };
  return (
    <div className="mh-set-project-field" data-wide="">
      <Input
        size="sm"
        dir="ltr"
        aria-label={gt`Worktree location`}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        autoCapitalize="none"
        spellCheck={false}
        placeholder={mixed ? gt`Mixed` : gt`Default`}
        defaultValue={mixed ? "" : saved}
        onFocus={(event) => {
          draft.current = event.target.value;
        }}
        onChange={(event) => {
          edited.current = true;
          setInvalid(false);
          onEdit();
          draft.current = resolvePastedPath(draft.current, event.target.value);
          event.target.value = draft.current;
        }}
        onBlur={(event) => commit(event.target)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            // Base UI's Escape dismiss skips isComposing, not a bare keyCode 229 from an IME.
            if (event.key === "Escape") event.stopPropagation();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            commit(event.currentTarget);
          } else if (event.key === "Escape" && (edited.current || invalid)) {
            // Undoes the unsaved edit; an unhandled Escape closes the settings page.
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.value = mixed ? "" : saved;
            draft.current = event.currentTarget.value;
            edited.current = false;
            setInvalid(false);
          }
        }}
      />
      {invalid ? (
        <p id={errorId} role="alert" className="mh-set-project-error">
          <T>Enter a full folder path, such as D:\worktrees or ~/worktrees, not a whole drive.</T>
        </p>
      ) : null}
    </div>
  );
}

type SaveOptions = Parameters<ReturnType<typeof useUpdateScopedSettings>>[1];

/** What a rule's number counts: its most, and the one a rule turned on starts from. */
const RULE_UNITS = {
  days: { maximum: 3650, first: 8 },
  worktrees: { maximum: 500, first: 20 },
} as const;

/** A rule's switch and, only while it is on, the age it waits for or the number it keeps. */
function RetentionControl({
  label,
  value,
  onChange,
  minimum = 1,
  unit = "days",
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null, onFailed: () => void) => void;
  minimum?: number;
  unit?: keyof typeof RULE_UNITS;
}) {
  const gt = useGT();
  const { maximum, first } = RULE_UNITS[unit];
  const limits = { minimum, maximum: maximum.toLocaleString() };
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  // Saving an age can start a cleanup sweep, so turning a rule on only opens a draft.
  // While its first save is in flight this holds that submission.
  const [enabling, setEnabling] = useState<"draft" | "edited" | { days: number } | null>(null);
  // Holds an age until Enter or focus leaves the row: one edited before focus moved to the
  // switch, so switching off never saves it first, or one stepped toward a rule's first age,
  // so raising it from 8 never saves a shorter age on the way.
  const [held, setHeld] = useState(false);
  // Hides a saved rule's age once it is switched off, so no blur can save it after null.
  const [switchedOff, setSwitchedOff] = useState(false);
  // An age is judged once the field is left, and not again until it is edited.
  const [judged, setJudged] = useState(false);
  const [edited, setEdited] = useState(false);
  // Base UI NumberField keeps unparseable text (""/"+") internally, so Escape remounts it.
  const [resetKey, setResetKey] = useState(0);
  const errorId = useId();
  if (savedValue !== value) {
    setSavedValue(value);
    setDraft(value);
    setEnabling(null);
    setHeld(false);
    setSwitchedOff(false);
    setJudged(false);
  }
  const pending = typeof enabling === "object" ? enabling : null;
  const saved = pending?.days ?? value;
  const on = (value !== null && !switchedOff) || enabling !== null;
  if (!on && edited) setEdited(false);
  const row = useRef<HTMLDivElement>(null);
  const isAge = (next: number | null): next is number =>
    next !== null && Math.round(next) >= minimum && Math.round(next) <= maximum;
  const invalid = judged && !isAge(draft);
  const refocusInput = useRef(false);

  const commit = (next: number) => {
    const days = Math.round(next);
    setDraft(days);
    setHeld(false);
    if (days === pending?.days) return;
    if (value !== null) {
      onChange(days, () => {});
      return;
    }
    const submission = { days };
    setEnabling(submission);
    onChange(days, () => setEnabling((current) => (current === submission ? null : current)));
  };

  const switchOff = () => {
    setDraft(value);
    setHeld(false);
    setJudged(false);
    setEnabling(null);
    if (value === null && pending === null) return;
    setSwitchedOff(true);
    onChange(null, () => setSwitchedOff(false));
  };

  return (
    <div
      ref={row}
      className="mh-set-storage-rule"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (on && !isAge(draft)) setJudged(true);
        else if (held && draft !== null) commit(draft);
        else setEnabling((current) => (typeof current === "string" ? null : current));
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
        if (!held && !edited && draft === saved && typeof enabling !== "string") return;
        // An unhandled Escape closes the settings page.
        event.preventDefault();
        event.stopPropagation();
        setDraft(saved);
        setHeld(false);
        setEdited(false);
        setJudged(false);
        setEnabling((current) => (typeof current === "string" ? null : current));
        if (typeof enabling !== "string") {
          refocusInput.current = event.target instanceof HTMLInputElement;
          setResetKey((current) => current + 1);
        }
      }}
    >
      {on ? (
        <div className="mh-set-storage-age">
          <span aria-hidden="true">
            {unit === "days"
              ? gt({ context: "before a number of days" })`After`
              : gt({ context: "before a number of worktrees" })`Keep`}
          </span>
          <NumberField
            key={resetKey}
            value={draft}
            min={minimum}
            max={maximum}
            allowOutOfRange
            step={1}
            size="sm"
            className="w-auto"
            onValueChange={(next, { reason }) => {
              setDraft(next);
              if (reason === "input-paste") setEdited(true);
              setJudged(false);
              setEnabling((current) => (current === "draft" ? "edited" : current));
            }}
            onValueCommitted={(next, { reason, event }) => {
              setEdited(false);
              if (!isAge(next)) {
                setHeld(false);
                setJudged(true);
              } else if (
                reason === "input-blur"
                  ? event instanceof FocusEvent &&
                    event.relatedTarget instanceof Node &&
                    row.current?.contains(event.relatedTarget)
                  : value === null
              ) {
                setDraft(next);
                setHeld(true);
              } else commit(next);
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Decrease ${{ label }}`} />
              <NumberFieldInput
                ref={(node) => {
                  if (!node || !refocusInput.current) return;
                  refocusInput.current = false;
                  node.focus();
                  node.select();
                }}
                aria-label={
                  unit === "days" ? gt`${{ label }} in days` : gt`${{ label }}, number of worktrees`
                }
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                autoFocus={value === null}
                size={4}
                className="w-auto grow-0 text-right"
                // Any typed or pasted edit replaces a held age: NumberField commits it on blur itself,
                // and text it cannot parse must not leave an earlier age to be saved.
                onChange={(event) => {
                  setHeld(false);
                  setJudged(false);
                  setEdited(true);
                  if (!/\p{N}/u.test(event.currentTarget.value)) setDraft(null);
                }}
                onPaste={() => setHeld(false)}
                onBlur={() => setEdited(false)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    if (!isAge(draft)) {
                      setJudged(true);
                      return;
                    }
                    // Blurring lets NumberField parse the visible text and commit it once. It
                    // skips an unedited value, so an untouched draft is committed here.
                    const input = event.currentTarget;
                    const shown = input.value === new Intl.NumberFormat().format(draft);
                    if (enabling === "draft" && shown) commit(draft);
                    commitNumberFieldOnEnter(event);
                  }
                }}
              />
              <span aria-hidden="true" className="mh-set-storage-unit">
                {unit === "days"
                  ? gt`${plural(
                      { count: draft ?? 0 },
                      {
                        one: "day",
                        other: "days",
                      },
                    )}`
                  : gt`${plural(
                      { count: draft ?? 0 },
                      {
                        one: "worktree",
                        other: "worktrees",
                      },
                    )}`}
              </span>
              <NumberFieldIncrement aria-label={gt`Increase ${{ label }}`} />
            </NumberFieldGroup>
          </NumberField>
        </div>
      ) : null}
      <Switch
        aria-label={label}
        checked={on}
        // Keeps focus in the age field, so switching off never commits an edited age first.
        onMouseDown={(event) => event.preventDefault()}
        onCheckedChange={(enabled) => {
          if (enabled) {
            setDraft(first);
            setEnabling("draft");
          } else switchOff();
        }}
      />
      {on && invalid ? (
        <p id={errorId} role="alert" className="mh-set-project-error">
          {unit === "days"
            ? gt`Enter a number of days from ${{ minimum: limits.minimum }} to ${{ maximum: limits.maximum }}.`
            : gt`Enter a number of worktrees from ${{ minimum: limits.minimum }} to ${{ maximum: limits.maximum }}.`}
        </p>
      ) : null}
    </div>
  );
}

const KEEP_WHEN_LABELS = {
  "any-local-files": msg("Any local files"),
  "uncommitted-changes": msg("Uncommitted changes"),
  "tracked-changes": msg("Edited tracked files"),
} as const;

function lastRunSummary(
  entries: readonly { readonly label: string; readonly counts: string }[],
  machineCount: number,
  resolve: MessageResolver = mSource,
) {
  const first = entries[0];
  if (!first) return "";
  if (machineCount <= 1) return first.counts;
  if (entries.length === machineCount && entries.every((entry) => entry.counts === first.counts)) {
    return resolve(msg`${{ counts: first.counts }} on every machine`);
  }
  return entries.map((entry) => `${entry.label}: ${entry.counts}`).join("; ");
}

function CleanupResults({
  report,
  environmentLabel,
}: {
  report: StorageCleanupReport;
  /** Told with every result when the last run covers more than one machine. */
  environmentLabel: string | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  return (
    <>
      {report.entries.map((entry, index) => {
        const name =
          entry.kind === "worktree"
            ? ((entry.threadId === null
                ? entry.path
                : entry.path?.split(/[\\/]/).findLast(Boolean)) ?? gt`Worktrees`)
            : entry.kind === "logs"
              ? gt`Rotated logs`
              : gt`Browser artifacts`;
        const size =
          entry.outcome === "removed" || (entry.outcome === "kept" && entry.bytes !== null)
            ? [
                ...(entry.kind !== "worktree" && entry.files !== null
                  ? [
                      gt`${plural(
                        { count: entry.files },
                        {
                          one: part`${{ formatted: entry.files.toLocaleString(locale) }} file`,
                          other: part`${{ formatted: entry.files.toLocaleString(locale) }} files`,
                        },
                      )}`,
                    ]
                  : []),
                ...(entry.bytes !== null ? [formatBytes(entry.bytes)] : []),
              ].join(", ")
            : "";
        const facts = [
          { term: gt`Machine`, fact: environmentLabel },
          { term: gt`Project`, fact: entry.projectPath },
          { term: gt`Folder`, fact: entry.path === name ? null : entry.path },
          { term: gt`Conversation`, fact: entry.threadTitle },
        ].filter(({ fact }) => fact);
        return (
          <div
            key={`${entry.path ?? entry.kind}:${entry.threadId ?? index}`}
            className="mh-set-item mh-set-storage-result"
          >
            <div className="mh-set-item-body">
              <h3 className="mh-set-item-title">
                <span className="min-w-0 wrap-anywhere select-text">{name}</span>
              </h3>
              <p
                className="mh-set-item-note select-text"
                data-tone={entry.outcome === "failed" ? "bad" : undefined}
              >
                {entry.reason}
              </p>
              {facts.length > 0 ? (
                <dl className="mh-set-storage-facts">
                  {facts.map(({ term, fact }) => (
                    <div key={term}>
                      <dt>{term}</dt>
                      <dd>{fact}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
            {size ? <span className="mh-set-item-end">{size}</span> : null}
          </div>
        );
      })}
      {report.omittedCount > 0 && (
        <p className="mh-set-hint">
          {environmentLabel === null
            ? gt`${plural(
                { omitted: report.omittedCount },
                {
                  one: part`${{ count: report.omittedCount.toLocaleString(locale) }} more result.`,
                  other: part`${{ count: report.omittedCount.toLocaleString(locale) }} more results.`,
                },
              )}`
            : gt`${plural(
                { omitted: report.omittedCount },
                {
                  one: part`${{ environment: environmentLabel }}: ${{ count: report.omittedCount.toLocaleString(locale) }} more result.`,
                  other: part`${{ environment: environmentLabel }}: ${{ count: report.omittedCount.toLocaleString(locale) }} more results.`,
                },
              )}`}
        </p>
      )}
      {report.entries.length === 0 && report.omittedCount === 0 && (
        <p className="mh-set-hint">
          {environmentLabel === null ? (
            <T>Nothing needed cleaning up.</T>
          ) : (
            <T>
              <Var>{environmentLabel}</Var>: Nothing needed cleaning up.
            </T>
          )}
        </p>
      )}
    </>
  );
}

const storageCleanupReportsAtom = environmentAtomList(
  "web-storage-cleanup-reports",
  (environmentId) => serverEnvironment.storageCleanupReport({ environmentId, input: {} }),
);
const storageCleanupPermissionsAtom = environmentAtomList(
  "web-storage-cleanup-permissions",
  serverEnvironment.runStorageCleanup.permissionAtom,
);

/** Each connected machine's last cleanup report, or null until it has one. */
function useCleanupReports() {
  const { connectedEnvironments } = useSettingsScope();
  const ids = connectedEnvironments
    .filter(
      (environment) =>
        environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
    )
    .map(({ environmentId }) => environmentId);
  const reports = useAtomValue(storageCleanupReportsAtom(environmentIdsKey(ids)));
  return new Map(
    ids.map((environmentId, index) => {
      const query = reports[index]!;
      return [environmentId, query._tag === "Success" ? query.value : null];
    }),
  );
}

const enabledWorktreeRules = (rules: WorktreeCleanupRules) => activeRemovalRules(rules).length;

/** The worktree rules, which have their own page, with how many are on. */
function WorktreeCleanupLink() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { targets } = useSettingsScope();
  const onDisk = worktreesOnDisk(useCleanupReports(), targets);
  const [count = 0, ...others] = new Set(
    targets.map((target) => enabledWorktreeRules(resolveWorktreeCleanup(target.settings, null))),
  );
  const { id, title } = setting("storage-worktrees");
  return (
    <SettingsLinkItem
      to="/settings/worktrees"
      hash={id}
      title={title}
      note={
        onDisk === null
          ? gt`Which worktrees are removed on their own, in Worktrees.`
          : gt`${plural(
              { count: onDisk.total },
              {
                one: part`${{ formatted: onDisk.total.toLocaleString() }} worktree on disk.`,
                other: part`${{ formatted: onDisk.total.toLocaleString() }} worktrees on disk.`,
              },
            )} Choose which are removed on their own, in Worktrees.`
      }
      value={
        others.length > 0
          ? gt({ context: "values differ across targets" })`Mixed`
          : gt`${plural(
              { count },
              {
                "=0": "Off",
                one: part`${{ count }} rule on`,
                other: part`${{ count }} rules on`,
              },
            )}`
      }
    />
  );
}

function CleanupSection() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { connectedEnvironments } = useSettingsScope();
  const [pending, setPending] = useState(false);
  const run = useAtomCommand(serverEnvironment.runStorageCleanup);
  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
  );
  const supportedIds = supported.map(({ environmentId }) => environmentId);
  const reports = useAtomValue(storageCleanupReportsAtom(environmentIdsKey(supportedIds)));
  const permissions = useAtomValue(storageCleanupPermissionsAtom(environmentIdsKey(supportedIds)));
  const state = supportedIds.map((environmentId, index) => {
    const query = reports[index]!;
    return {
      environmentId,
      allowed: permissions[index]!,
      report: query._tag === "Success" ? query.value : null,
      loading: query.waiting,
      failed: query._tag === "Failure",
    };
  });
  const hasRules = supported.some((environment) => {
    const settings = environment.serverConfig?.settings;
    if (!settings) return false;
    return (
      settings.storageCleanup.browserArtifactsAfterDays !== null ||
      settings.storageCleanup.logsAfterDays !== null ||
      enabledWorktreeRules(resolveWorktreeCleanup(settings, null)) > 0 ||
      Object.values(settings.projectSettingsOverrides).some(
        (override) =>
          override.worktreeCleanup?.mode === "custom" &&
          enabledWorktreeRules(override.worktreeCleanup.rules) > 0,
      )
    );
  });
  if (supported.length === 0) return null;
  const summaries = supported.map((environment) => {
    const query = state.find((entry) => entry.environmentId === environment.environmentId);
    const report = query?.report ?? null;
    return {
      environment,
      report,
      label: settingsScopeEnvironmentLabel(environment, connectedEnvironments),
      counts: report
        ? report.counts.failed > 0
          ? gt`${{ removed: report.counts.removed }} removed, ${{ kept: report.counts.kept }} kept, ${{ failed: report.counts.failed }} failed`
          : gt`${{ removed: report.counts.removed }} removed, ${{ kept: report.counts.kept }} kept`
        : "",
      description: report
        ? report.counts.failed > 0
          ? gt`${plural(
              { count: report.counts.failed },
              {
                one: part`Last run ${{ when: formatRelativeTimeLabel(report.finishedAt, messages, nowMs) }}. ${{ bytes: formatBytes(report.bytesFreed) }} recovered. ${{ count: report.counts.failed }} item couldn't be removed.`,
                other: part`Last run ${{ when: formatRelativeTimeLabel(report.finishedAt, messages, nowMs) }}. ${{ bytes: formatBytes(report.bytesFreed) }} recovered. ${{ count: report.counts.failed }} items couldn't be removed.`,
              },
            )}`
          : gt`Last run ${{ when: formatRelativeTimeLabel(report.finishedAt, messages, nowMs) }}. ${{ bytes: formatBytes(report.bytesFreed) }} recovered.`
        : query?.failed
          ? gt`Could not load the last run.`
          : query?.loading
            ? gt`Loading last run…`
            : gt`Cleanup hasn't run yet.`,
    };
  });
  const deleteNow = async () => {
    if (pending) return;
    setPending(true);
    await Promise.all(
      supported
        .filter((environment) =>
          state.some((entry) => entry.environmentId === environment.environmentId && entry.allowed),
        )
        .map(async (environment) => {
          const result = await run({ environmentId: environment.environmentId, input: {} });
          if (result._tag === "Success") {
            const failures = result.value.entries.filter((entry) => entry.outcome === "failed");
            if (failures.length > 0)
              toastManager.add({
                type: "error",
                title: gt`Cleanup failed on ${{ label: environment.label }}`,
                description: failures[0]!.reason,
              });
          } else if (!isAtomCommandInterrupted(result)) {
            toastManager.add({
              type: "error",
              title: gt`Could not run cleanup on ${{ label: environment.label }}`,
              description: atomCommandFailureMessage(result, await getMessages()),
            });
          }
        }),
    ).finally(() => setPending(false));
  };
  return (
    <SettingsSection
      id="storage-cleanup"
      title={gt`Storage cleanup`}
      description={gt`Rules that are on run every hour. You can also run them all at once.`}
    >
      <SettingsRow
        {...setting("storage-delete-now")}
        description={
          !hasRules
            ? gt`Turn on a cleanup rule to use this.`
            : summaries.map(({ environment, label, description }) => (
                <span key={environment.environmentId} className="block">
                  {supported.length > 1 ? `${label}: ` : ""}
                  {description}
                </span>
              ))
        }
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={pending || !hasRules || !state.some((entry) => entry.allowed)}
            onClick={() => void deleteNow()}
          >
            {pending ? gt`Deleting…` : gt`Delete now`}
          </Button>
        }
      />
      <WorktreeCleanupLink />
      {summaries.some(({ report }) => report !== null) && (
        <FoldedSettingsSection
          id="storage-cleanup-last-run"
          title={gt`Last run`}
          headerPlacement="inside"
          summary={lastRunSummary(
            summaries.filter(({ report }) => report !== null),
            connectedEnvironments.length,
            messages,
          )}
        >
          {summaries.map(
            ({ environment, label, report }) =>
              report && (
                <CleanupResults
                  key={environment.environmentId}
                  report={report}
                  environmentLabel={connectedEnvironments.length > 1 ? label : null}
                />
              ),
          )}
        </FoldedSettingsSection>
      )}
    </SettingsSection>
  );
}

function supportsStorageCleanup(
  environments: ReadonlyArray<{
    readonly serverConfig: {
      readonly environment: { readonly capabilities: { readonly storageCleanup?: boolean } };
    } | null;
  }>,
) {
  return environments.every(
    (environment) => environment.serverConfig?.environment.capabilities.storageCleanup === true,
  );
}

/** Narrows a mixed selection to the machines that support cleanup. */
function StorageCleanupScopeNotice() {
  const gt = useGT();
  const { connectedEnvironments } = useSettingsScope();
  return (
    <SettingsScopeNotice
      inline
      target="environment"
      eligibleEnvironmentIds={connectedEnvironments
        .filter(
          (environment) =>
            environment.serverConfig?.environment.capabilities.storageCleanup === true,
        )
        .map((environment) => environment.environmentId)}
    >
      {gt`Update the selected environments to use storage cleanup, or choose a machine that supports it.`}
    </SettingsScopeNotice>
  );
}

const KEEP_WHEN_OPTIONS = [
  "any-local-files",
  "uncommitted-changes",
  "tracked-changes",
] as const satisfies readonly WorktreeKeepWhen[];

// Each choice says what it spares and what a removal deletes, as storageCleanup.ts checks them.
const KEEP_WHEN_KEEPS = {
  "any-local-files": msg("Keeps edits, untracked files and ignored files such as .env."),
  "uncommitted-changes": msg("Keeps edits and untracked files."),
  "tracked-changes": msg("Keeps only edits to tracked files."),
} satisfies Record<WorktreeKeepWhen, string>;

const KEEP_WHEN_DELETES = {
  "any-local-files": msg(
    "node_modules doesn't count: a worktree whose only local files are in node_modules is removed, node_modules included.",
  ),
  "uncommitted-changes": msg(
    "Ignored files are deleted with the worktree, including .env and node_modules.",
  ),
  "tracked-changes": msg(
    "Untracked and ignored files are deleted with the worktree, including .env and node_modules.",
  ),
} satisfies Record<WorktreeKeepWhen, string>;

const WORKTREE_RULE_TITLES = {
  worktreeOnDelete: msg("Delete worktrees with their conversation"),
  worktreeOnMerge: msg("Delete merged worktrees"),
  worktreeAfterDays: msg("Delete inactive worktrees"),
  worktreeSettledAfterDays: msg("Delete settled worktrees"),
  worktreeUnchanged: msg("Delete unchanged worktrees"),
  worktreeLimit: msg("Limit worktrees per project"),
  worktreeKeepWhen: msg("Keep worktrees with local changes"),
} satisfies Record<WorktreeRuleKey, string>;

const PROJECT_CLEANUP_MODES = {
  inherit: msg("Inherit"),
  off: msg("Off"),
  custom: msg("Custom"),
} satisfies Record<ProjectCleanupMode, string>;

export function WorktreeCleanupSection() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const keepName = useId();
  const { scope, environments, connectedEnvironments, targets, target } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const current = resolveWorktreeCleanup(scopedSettings, null);
  const settings = { ...scopedSettings.storageCleanup, ...current };
  const projectMode = (entry: ScopedSettingsTarget | null) =>
    entry?.sources.worktreeCleanup === "project"
      ? (entry.settings.worktreeCleanup?.mode ?? "inherit")
      : "inherit";
  const mode = projectMode(target);
  const mixedModes = targets.some((entry) => projectMode(entry) !== mode);
  const updateSettings = useUpdateScopedSettings();
  const clearSettings = useClearScopedSettings();
  // Edits stay here until the review is saved: saving starts a cleanup sweep at once.
  const scopeKey = targets
    .map((entry) => `${entry.environmentId}:${entry.projectId ?? ""}`)
    .join(",");
  const [storedDraft, setStoredDraft] = useState<CleanupDraft | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [outcome, setOutcome] = useState<{ scopeKey: string; saved: boolean } | null>(null);
  const draft = storedDraft?.scopeKey === scopeKey ? storedDraft : null;
  const onDisk = worktreesOnDisk(useCleanupReports(), targets);
  const isMixed = (key: keyof StorageCleanupSettings) =>
    targets.some(
      (target) =>
        ({ ...target.settings.storageCleanup, ...resolveWorktreeCleanup(target.settings, null) })[
          key
        ] !== settings[key],
    );
  const ruleStatus = (key: keyof StorageCleanupSettings) =>
    isMixed(key) ? gt`Mixed across selected machines` : undefined;
  // A policy locks these through worktreeCleanup, which also reaches each project's own rules.
  const lockablePath = (key: keyof WorktreeCleanupRules) =>
    isProjectScope ? ["worktreeCleanup"] : ["worktreeCleanup", `storageCleanup.${key}`];
  const update = (patch: Partial<StorageCleanupSettings>, options?: SaveOptions) =>
    updateSettings({ storageCleanup: patch }, options);

  const nextMode = isProjectScope ? (draft?.mode ?? (mixedModes ? null : mode)) : null;
  const showsRules = !isProjectScope || nextMode === "custom";
  const shown = { ...current, ...draft?.rules };
  const changes = showsRules
    ? cleanupChanges(current, draft?.rules ?? {}, new Set(WORKTREE_RULE_KEYS.filter(isMixed)))
    : [];
  const modeChanged =
    isProjectScope && draft?.mode !== undefined && (mixedModes || draft.mode !== mode);
  const dirty = changes.length > 0 || modeChanged;
  const after = rulesAfterSave({
    current,
    machine: worktreeRulesOf(scopedSettings.storageCleanup),
    draft: showsRules ? (draft?.rules ?? {}) : {},
    mode: nextMode,
  });
  const widened = widenedRules(current, after);
  const removalRules = activeRemovalRules(after);
  const machines = connectedEnvironments
    .map((environment) => settingsScopeEnvironmentLabel(environment, connectedEnvironments))
    .join(", ");
  const shownOutcome = outcome?.scopeKey === scopeKey ? outcome : null;

  const days = (count: number) =>
    gt`${plural(
      { count },
      {
        one: part`${{ days: count.toLocaleString() }} day`,
        other: part`${{ days: count.toLocaleString() }} days`,
      },
    )}`;
  const valueText = (key: WorktreeRuleKey, value: WorktreeCleanupRules[WorktreeRuleKey]) =>
    key === "worktreeKeepWhen"
      ? messages(KEEP_WHEN_LABELS[value as WorktreeKeepWhen])
      : typeof value === "number"
        ? key === "worktreeLimit"
          ? gt`Keep ${{ count: value.toLocaleString() }}`
          : gt`After ${{ days: days(value) }}`
        : value
          ? gt`On`
          : gt`Off`;
  const changeFor = (key: WorktreeRuleKey) => changes.find((change) => change.key === key);
  /** Mixed status and, once a rule differs from what is saved, what that was. */
  const rowStatus = (key: WorktreeRuleKey, ...extra: ReadonlyArray<string | undefined>) => {
    const change = changeFor(key);
    const notes = [ruleStatus(key), ...extra].filter(Boolean).join(". ");
    if (!change && !notes) return undefined;
    return (
      <>
        {notes}
        {notes && change ? " " : null}
        {change && (
          <span className="s2-c10-was">
            {change.mixed
              ? gt`Saved values differ across selected machines`
              : gt`Saved: ${{ value: valueText(key, change.before) }}`}
          </span>
        )}
      </>
    );
  };
  const editRules = (patch: Partial<WorktreeCleanupRules>) => {
    setOutcome(null);
    setStoredDraft((previous) => {
      const base = previous?.scopeKey === scopeKey ? previous : null;
      return {
        scopeKey,
        ...(base?.mode ? { mode: base.mode } : {}),
        rules: { ...base?.rules, ...patch },
      };
    });
  };
  const editMode = (next: ProjectCleanupMode) => {
    setOutcome(null);
    setStoredDraft((previous) => ({
      scopeKey,
      mode: next,
      rules: previous?.scopeKey === scopeKey ? previous.rules : {},
    }));
  };
  const save = () => {
    if (!dirty || draft === null) return;
    const submitted = draft;
    const failed = () => {
      setStoredDraft((latest) => latest ?? submitted);
      setOutcome({ scopeKey: submitted.scopeKey, saved: false });
    };
    // Cleared first, so a save refused on the spot puts the draft straight back.
    setStoredDraft(null);
    setReviewing(false);
    setOutcome({ scopeKey, saved: true });
    const patch = cleanupRulesPatch(changes);
    if (!isProjectScope) update(patch, { onFailed: failed });
    else if (nextMode === "inherit") clearSettings(["worktreeCleanup"]);
    else if (nextMode === "off")
      updateSettings({ worktreeCleanup: { mode: "off" } }, { onFailed: failed });
    else
      updateSettings({ worktreeCleanup: { mode: "custom", rules: patch } }, { onFailed: failed });
  };

  if (
    isProjectScope &&
    connectedEnvironments.some(
      (environment) =>
        environment.serverConfig?.environment.capabilities.projectWorktreeCleanup !== true,
    )
  ) {
    return (
      <SettingsSection {...setting("storage-worktrees")} variant="plain">
        <SettingsScopeNotice inline target="all">
          {gt`Update the selected machines to configure project worktree cleanup.`}
        </SettingsScopeNotice>
      </SettingsSection>
    );
  }
  if (!supportsStorageCleanup(connectedEnvironments)) {
    return (
      <SettingsSection {...setting("storage-worktrees")} variant="plain">
        <StorageCleanupScopeNotice />
      </SettingsSection>
    );
  }

  const removalText = (key: WorktreeRuleKey) => {
    const age = after[key];
    switch (key) {
      case "worktreeOnDelete":
        return gt`Worktrees of conversations you delete, active or archived.`;
      case "worktreeOnMerge":
        return gt`Worktrees whose pull request is merged and whose commits are on the default branch.`;
      case "worktreeAfterDays":
        return gt`Worktrees whose conversations haven't been used for ${{ days: days(Number(age)) }}.`;
      case "worktreeSettledAfterDays":
        return age === 0
          ? gt`Worktrees of settled conversations, at the next cleanup.`
          : gt`Worktrees of conversations settled for ${{ days: days(Number(age)) }}.`;
      case "worktreeLimit":
        return gt`${plural(
          { count: Number(age) },
          {
            one: part`The oldest worktrees of settled or archived conversations, once a project has more than ${{ formatted: Number(age).toLocaleString() }} worktree.`,
            other: part`The oldest worktrees of settled or archived conversations, once a project has more than ${{ formatted: Number(age).toLocaleString() }} worktrees.`,
          },
        )}`;
      default:
        return gt`Worktrees of settled or archived conversations with no commits beyond the default branch.`;
    }
  };
  const settledSupported =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (environment) =>
        environment.serverConfig?.environment.capabilities.settledWorktreeCleanup === true,
    );
  const limitSupported =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (environment) => environment.serverConfig?.environment.capabilities.worktreeLimit === true,
    );
  const onDiskNote =
    onDisk === null
      ? undefined
      : onDisk.largest === onDisk.total
        ? gt`${{ count: onDisk.total.toLocaleString() }} on disk now`
        : gt`${{ count: onDisk.total.toLocaleString() }} on disk now, up to ${{ largest: onDisk.largest.toLocaleString() }} in one project`;
  const keepWhenSupported = connectedEnvironments.every(
    (environment) => environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
  );
  const keepMixed = isMixed("worktreeKeepWhen") && !changeFor("worktreeKeepWhen");

  return (
    <SettingsSection
      {...setting("storage-worktrees")}
      description={gt`Removes worktrees codeQomposer made. Their branches and conversations stay.`}
    >
      <>
        <p className="s2-c10-scope" data-stage2="C10">
          <MonitorIcon aria-hidden />
          <span>
            {machines
              ? gt`Rules for ${{ machines }}. They run every hour, and once right after you save. Only worktrees codeQomposer made can be removed.`
              : gt`They run every hour, and once right after you save. Only worktrees codeQomposer made can be removed.`}
          </span>
        </p>
        {isProjectScope && (
          <SettingsRow
            title={gt`Automatic worktree cleanup`}
            description={
              nextMode === "off"
                ? gt`This project's worktrees stay until you delete them.`
                : nextMode === "custom"
                  ? gt`This project uses the rules below.`
                  : gt`Each machine's own rules apply to this project.`
            }
            status={
              modeChanged ? (
                <span className="s2-c10-was">
                  {mixedModes
                    ? gt`Saved values differ across selected machines`
                    : gt`Saved: ${{ value: messages(PROJECT_CLEANUP_MODES[mode]) }}`}
                </span>
              ) : undefined
            }
            serverScoped
            settingKeys={["worktreeCleanup"]}
            mixed={mixedModes && nextMode === null}
            control={
              <Select
                value={nextMode}
                onValueChange={(next) => {
                  if (next === "inherit" || next === "off" || next === "custom") editMode(next);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Automatic worktree cleanup`}>
                  <SelectValue>
                    {nextMode === null ? gt`Mixed` : messages(PROJECT_CLEANUP_MODES[nextMode])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="inherit">
                    <T>Inherit</T>
                  </SelectItem>
                  <SelectItem value="off">
                    <T>Off</T>
                  </SelectItem>
                  <SelectItem value="custom">
                    <T>Custom</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        )}
        {showsRules && (
          <>
            <SettingsRow
              title={gt`Delete worktrees with their conversation`}
              status={rowStatus("worktreeOnDelete")}
              managedPaths={lockablePath("worktreeOnDelete")}
              description={gt`When a conversation is deleted, active or archived, its worktree goes too unless something else uses it or it has local changes.`}
              serverScoped={!isProjectScope}
              control={
                <Switch
                  aria-label={gt`Delete worktrees with their conversation`}
                  checked={shown.worktreeOnDelete}
                  onCheckedChange={(worktreeOnDelete) => editRules({ worktreeOnDelete })}
                />
              }
            />
            <SettingsRow
              title={gt`Delete merged worktrees`}
              status={rowStatus("worktreeOnMerge")}
              managedPaths={lockablePath("worktreeOnMerge")}
              description={gt`Once their pull request is merged and their commits are on the default branch.`}
              serverScoped={!isProjectScope}
              control={
                <Switch
                  aria-label={gt`Delete merged worktrees`}
                  checked={shown.worktreeOnMerge}
                  onCheckedChange={(worktreeOnMerge) => editRules({ worktreeOnMerge })}
                />
              }
            />
            <SettingsRow
              title={gt`Delete inactive worktrees`}
              status={rowStatus("worktreeAfterDays")}
              managedPaths={lockablePath("worktreeAfterDays")}
              description={gt`Once their conversations have not been used for a while.`}
              serverScoped={!isProjectScope}
              control={
                <RetentionControl
                  label={gt`Delete inactive worktrees`}
                  value={shown.worktreeAfterDays}
                  onChange={(worktreeAfterDays) => editRules({ worktreeAfterDays })}
                />
              }
            />
            {limitSupported && (
              <SettingsRow
                title={gt`Limit worktrees per project`}
                status={rowStatus("worktreeLimit", onDiskNote)}
                managedPaths={lockablePath("worktreeLimit")}
                description={gt`Each model in a comparison gets its own worktree. Over the limit, the oldest settled or archived ones are removed. Those with local changes, or commits that aren't on another branch or remote, always stay.`}
                serverScoped={!isProjectScope}
                control={
                  <RetentionControl
                    label={gt`Limit worktrees per project`}
                    value={shown.worktreeLimit}
                    unit="worktrees"
                    onChange={(worktreeLimit) => editRules({ worktreeLimit })}
                  />
                }
              />
            )}
            <AdvancedSettings
              // Settled and unchanged are found through the section's search result.
              targetIds={["storage-worktrees"]}
            >
              {settledSupported && (
                <SettingsRow
                  title={gt`Delete settled worktrees`}
                  managedPaths={lockablePath("worktreeSettledAfterDays")}
                  status={rowStatus(
                    "worktreeSettledAfterDays",
                    environments.length > connectedEnvironments.length
                      ? gt`Offline machines will not get this setting`
                      : undefined,
                  )}
                  description={gt`Once their conversation has been settled for a while. 0 days means at the next cleanup.`}
                  serverScoped={!isProjectScope}
                  control={
                    <RetentionControl
                      label={gt`Delete settled worktrees`}
                      value={shown.worktreeSettledAfterDays}
                      minimum={0}
                      onChange={(worktreeSettledAfterDays) =>
                        editRules({ worktreeSettledAfterDays })
                      }
                    />
                  }
                />
              )}
              <SettingsRow
                title={gt`Delete unchanged worktrees`}
                status={rowStatus("worktreeUnchanged")}
                managedPaths={lockablePath("worktreeUnchanged")}
                description={gt`Once their conversation is settled or archived, if they have no commits beyond the default branch.`}
                serverScoped={!isProjectScope}
                control={
                  <Switch
                    aria-label={gt`Delete unchanged worktrees`}
                    checked={shown.worktreeUnchanged}
                    onCheckedChange={(worktreeUnchanged) => editRules({ worktreeUnchanged })}
                  />
                }
              />
            </AdvancedSettings>
            {keepWhenSupported && (
              <SettingsRow
                {...setting("storage-worktree-keep-when")}
                className="s2-c10-keep-row"
                status={rowStatus("worktreeKeepWhen")}
                managedPaths={lockablePath("worktreeKeepWhen")}
                description={gt`Checked whenever a rule would remove a worktree. Anything this doesn't protect is deleted with the folder and can't be brought back.`}
                serverScoped={!isProjectScope}
                control={
                  <fieldset className="s2-c10-keep">
                    <legend className="sr-only">{gt`Keep a worktree that has`}</legend>
                    {KEEP_WHEN_OPTIONS.map((value) => {
                      const checked = !keepMixed && shown.worktreeKeepWhen === value;
                      const optionId = `${keepName}-${value}`;
                      return (
                        <div
                          key={value}
                          className="s2-c10-option"
                          data-checked={checked || undefined}
                        >
                          <input
                            id={optionId}
                            type="radio"
                            name={keepName}
                            value={value}
                            checked={checked}
                            className="s2-c10-radio"
                            aria-describedby={`${optionId}-note`}
                            onChange={() => editRules({ worktreeKeepWhen: value })}
                          />
                          <label htmlFor={optionId} className="s2-c10-option-label">
                            {messages(KEEP_WHEN_LABELS[value])}
                            {value === DEFAULT_SERVER_SETTINGS.storageCleanup.worktreeKeepWhen && (
                              <span className="s2-c10-tag">
                                <T>Default</T>
                              </span>
                            )}
                          </label>
                          <div id={`${optionId}-note`} className="s2-c10-option-note">
                            <p className="s2-c10-option-keeps">
                              <ShieldCheckIcon aria-hidden />
                              <span>{messages(KEEP_WHEN_KEEPS[value])}</span>
                            </p>
                            <p className="s2-c10-option-deletes">
                              <TriangleAlertIcon aria-hidden />
                              <span>{messages(KEEP_WHEN_DELETES[value])}</span>
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </fieldset>
                }
              />
            )}
          </>
        )}
        <div className="s2-c10-summary" data-dirty={dirty || undefined}>
          <p className="s2-c10-summary-text">
            {dirty ? (
              <>
                <span className="s2-c10-tag" data-tone="wait">
                  <T>Unsaved changes</T>
                </span>{" "}
                {gt`${plural(
                  { count: changes.length + (modeChanged ? 1 : 0) },
                  {
                    one: part`${{ formatted: (changes.length + (modeChanged ? 1 : 0)).toLocaleString() }} change is waiting for review. Nothing is saved or removed until you save it.`,
                    other: part`${{ formatted: (changes.length + (modeChanged ? 1 : 0)).toLocaleString() }} changes are waiting for review. Nothing is saved or removed until you save them.`,
                  },
                )}`}
              </>
            ) : (
              gt`Opening this page changes nothing. Change a rule, then review it before it's saved.`
            )}
          </p>
          {dirty && (
            <div className="s2-c10-actions">
              <Button variant="outline" size="sm" onClick={() => setStoredDraft(null)}>
                <T>Discard changes</T>
              </Button>
              <Button size="sm" onClick={() => setReviewing(true)}>
                <T>Review changes</T>
              </Button>
            </div>
          )}
          <p className="s2-c10-status" role="status">
            {shownOutcome?.saved && !dirty
              ? gt`Sent to ${{ machines: machines || gt`the selected machines` }}. Once it is saved there, a cleanup starts right away, then runs every hour. Branches and conversations stay.`
              : shownOutcome && !shownOutcome.saved && dirty
                ? gt`Not saved. The rules you had still apply, and your changes are back for review.`
                : ""}
          </p>
        </div>
        <AlertDialog open={reviewing && dirty} onOpenChange={setReviewing}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {machines ? gt`Save cleanup rules for ${{ machines }}?` : gt`Save cleanup rules?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {widened.length > 0
                  ? gt`Saving starts a cleanup right away, and it can remove worktrees the new rules reach. After that it runs every hour. Branches and conversations always stay.`
                  : gt`Saving starts a cleanup right away. These changes don't make more worktrees removable than the saved rules do. Branches and conversations always stay.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="s2-c10-review" data-stage2="C10">
              <h3 className="s2-c10-review-heading">
                <T>Your changes</T>
              </h3>
              <ul className="s2-c10-review-list">
                {modeChanged && draft?.mode && (
                  <li>
                    {gt`${{ rule: gt`Automatic worktree cleanup` }}: ${{ before: mixedModes ? gt`Mixed` : messages(PROJECT_CLEANUP_MODES[mode]) }} → ${{ after: messages(PROJECT_CLEANUP_MODES[draft.mode]) }}`}
                  </li>
                )}
                {changes.map((change) => (
                  <li key={change.key}>
                    {gt`${{ rule: messages(WORKTREE_RULE_TITLES[change.key]) }}: ${{ before: change.mixed ? gt`Mixed` : valueText(change.key, change.before) }} → ${{ after: valueText(change.key, change.after) }}`}
                  </li>
                ))}
              </ul>
              <h3 className="s2-c10-review-heading">
                <T>What cleanup can remove after you save</T>
              </h3>
              {removalRules.length > 0 ? (
                <ul className="s2-c10-review-list">
                  {removalRules.map((key) => (
                    <li key={key}>
                      {removalText(key)}
                      {widened.includes(key) && (
                        <>
                          {" "}
                          <span className="s2-c10-tag" data-tone="wait">
                            <T>Reaches more</T>
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="s2-c10-review-note">
                  <T>No rule is on, so cleanup removes no worktrees.</T>
                </p>
              )}
              {removalRules.length > 0 && (
                <p className="s2-c10-review-loss" data-tone="bad">
                  <TriangleAlertIcon aria-hidden />
                  <span>
                    {gt`With “${{ choice: messages(KEEP_WHEN_LABELS[after.worktreeKeepWhen]) }}”: ${{ deletes: messages(KEEP_WHEN_DELETES[after.worktreeKeepWhen]) }} Deleted files can't be brought back.`}
                    {widened.includes("worktreeKeepWhen") && (
                      <>
                        {" "}
                        <T>This protects less than the saved choice.</T>
                      </>
                    )}
                  </span>
                </p>
              )}
              <p className="s2-c10-review-note">
                <T>
                  Never removed: worktrees codeQomposer didn't make, worktrees whose conversation is
                  pinned, running or has an open terminal, and worktrees your protection choice
                  keeps.
                </T>
              </p>
            </div>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Keep editing</T>
              </AlertDialogClose>
              <Button variant={widened.length > 0 ? "destructive" : "default"} onClick={save}>
                <T>Save rules</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
        {!isProjectScope &&
          connectedEnvironments.some(
            (environment) =>
              environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
          ) && (
            <SettingsLinkItem
              to="/settings/maintenance"
              hash="storage-cleanup"
              title={gt`Storage cleanup`}
              note={gt`Run these rules now, and see what the last run removed, in Advanced.`}
            />
          )}
      </>
    </SettingsSection>
  );
}

/** What saved site versions use on each machine, against the limit that removes the oldest. */
function PreviewCapturesRow() {
  const gt = useGT();
  const { connectedEnvironments } = useSettingsScope();
  const reports = useCleanupReports();
  const usage = connectedEnvironments.flatMap((environment) => {
    const previewVersions = reports.get(environment.environmentId)?.previewVersions;
    return previewVersions ? [{ ...previewVersions, environment }] : [];
  });
  if (usage.length === 0) return null;
  return (
    <SettingsRow
      title={gt`Preview captures`}
      description={
        <>
          {usage.map(({ environment, bytes, maxBytes, maxPerThread }) => (
            <span key={environment.environmentId} className="block">
              {connectedEnvironments.length > 1
                ? `${settingsScopeEnvironmentLabel(environment, connectedEnvironments)}: `
                : ""}
              {gt`${{ used: formatBytes(bytes) }} of ${{ limit: formatBytes(maxBytes) }} used. Each conversation keeps up to ${{ count: maxPerThread.toLocaleString() }} versions.`}
            </span>
          ))}
          {gt`Past either limit the oldest are removed, but never your reference or one you are comparing.`}
        </>
      }
    />
  );
}

/** Retention for logs and captures, and the manual cleanup run, which covers worktrees too. */
export function StorageCleanupSections() {
  const gt = useGT();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const settings = scopedSettings.storageCleanup;
  const targetIdsKey = environmentIdsKey(targets.map((target) => target.environmentId).sort());
  const artifactsMixed =
    targets.length > 1 &&
    targets.some(
      (target) =>
        target.settings.storageCleanup.browserArtifactsAfterDays !==
        settings.browserArtifactsAfterDays,
    );
  const logsMixed =
    targets.length > 1 &&
    targets.some(
      (target) => target.settings.storageCleanup.logsAfterDays !== settings.logsAfterDays,
    );
  const settledArtifactsStatus = useDebouncedValue(`${targetIdsKey}:${artifactsMixed}`, 300);
  const settledLogsStatus = useDebouncedValue(`${targetIdsKey}:${logsMixed}`, 300);
  const artifactsStatus =
    targets.length > 1 && settledArtifactsStatus === `${targetIdsKey}:true`
      ? gt`Mixed across selected machines`
      : undefined;
  const logsStatus =
    targets.length > 1 && settledLogsStatus === `${targetIdsKey}:true`
      ? gt`Mixed across selected machines`
      : undefined;
  if (scope.kind === "project" || scope.kind === "checkout") return null;
  const update = (patch: Partial<StorageCleanupSettings>, options: SaveOptions) =>
    updateSettings({ storageCleanup: patch }, options);
  const databaseStorageNotice = (
    <DatabaseStorageNotice
      environments={connectedEnvironments.filter(
        (environment) =>
          environment.serverConfig?.environment.capabilities.databaseStorage === true,
      )}
    />
  );
  if (!supportsStorageCleanup(connectedEnvironments)) {
    return (
      <>
        <SettingsSection id="storage-artifacts" title={gt`Artifacts and logs`} variant="plain">
          <StorageCleanupScopeNotice />
        </SettingsSection>
        {databaseStorageNotice}
      </>
    );
  }

  // Machines report their databases after the page renders, so the notice goes last to push nothing down.
  return (
    <>
      <SettingsSection id="storage-artifacts" title={gt`Artifacts and logs`}>
        <AnimatedHeight>
          <SettingsRow
            title={gt`Delete old browser artifacts`}
            status={artifactsStatus}
            managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
            description={gt`Saved browser captures. Links to a deleted capture no longer open.`}
            serverScoped
            control={
              <RetentionControl
                label={gt`Delete old browser artifacts`}
                value={settings.browserArtifactsAfterDays}
                onChange={(browserArtifactsAfterDays, onFailed) =>
                  update({ browserArtifactsAfterDays }, { onFailed })
                }
              />
            }
          />
        </AnimatedHeight>
        <AnimatedHeight>
          <SettingsRow
            title={gt`Delete old rotated logs`}
            status={logsStatus}
            managedPaths={["storageCleanup.logsAfterDays"]}
            description={gt`Log files that are full and no longer written to. Current logs are kept.`}
            serverScoped
            control={
              <RetentionControl
                label={gt`Delete old rotated logs`}
                value={settings.logsAfterDays}
                onChange={(logsAfterDays, onFailed) => update({ logsAfterDays }, { onFailed })}
              />
            }
          />
        </AnimatedHeight>
        <PreviewCapturesRow />
      </SettingsSection>
      <CleanupSection />
      {databaseStorageNotice}
    </>
  );
}
