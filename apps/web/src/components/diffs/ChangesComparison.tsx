import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { turnChanges } from "@t3tools/client-runtime/state/thread-repositories";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import type {
  RepositoryIdentity,
  ReviewBranchCommitsResult,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { fileBasename } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  MessageSquare,
  Search,
  X,
  type LucideIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { type DiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { formatWorkspaceRelativePath } from "~/filePathDisplay";
import { buildBaseRefChoices, filterBaseRefChoices } from "~/lib/baseRefChoices";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { DiffLineStat } from "~/lib/diffRendering";
import { useQuietThreadVisibleTurnItems } from "~/state/entities";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { formatShortTimestamp } from "~/timestampFormat";
import { formatCompactDiffCount } from "../chat/DiffStatLabel";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";

interface RepositoryChoices {
  readonly selected: string;
  readonly items: ReadonlyArray<{
    readonly value: string;
    readonly name: string;
    readonly detail?: string;
  }>;
  readonly onSelect: (value: string) => void;
}

interface Props {
  threadRef: ScopedThreadRef | null;
  selection: Exclude<DiffPanelSelection, { kind: "latest-turn" }>;
  scopeLabel: string;
  turns: ReadonlyArray<ThreadCheckpointSummary>;
  timestampFormat: TimestampFormat;
  commitsQuery: EnvironmentQueryView<ReviewBranchCommitsResult>;
  /** Commits load only while the picker is open or a commit is on screen. */
  onScopePickerOpenChange: (open: boolean) => void;
  repository: RepositoryIdentity | null | undefined;
  repositories: RepositoryChoices | null;
  /** The repository the commits come from, when it is not the thread's folder. */
  repositoryPath: string | null;
  /** The thread's folder is not a repository, so only its turns and tool calls have changes. */
  turnDiffsOnly: boolean;
  canReadFiles: boolean;
  fileAccessError: string | null | undefined;
  baseRef: string;
  headRef: string;
  refsCwd: string | undefined;
  toolCwd: string | undefined;
  canSelectBranchBase: boolean;
  fileCount: number;
  stat: DiffLineStat;
  incomplete: boolean;
  currentBranch: string | null | undefined;
  isGitRepo: boolean;
  rememberedBaseRef: string | null;
  toolPath: string | undefined;
  commitParent: string | null | undefined;
}

const icons = {
  branch: GitBranch,
  unstaged: FileDiff,
  commit: GitCommitHorizontal,
  turn: MessageSquare,
  "tool-call": FileCode2,
};
const automatic = "__automatic_base_ref__";
type Tab = "git" | "turn" | "tool-call" | "commit";

function BasePicker({
  props,
  open,
  onOpenChange,
}: {
  props: Props;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { threadRef, selection, baseRef, headRef, refsCwd } = props;
  const [query, setQuery] = useState("");
  const refs = (refKind: "local" | "remote") =>
    open && threadRef && refsCwd
      ? vcsEnvironment.listRefs({
          environmentId: threadRef.environmentId,
          input: {
            cwd: refsCwd,
            includeMatchingRemoteRefs: true,
            refKind,
            ...(query.trim() ? { query: query.trim() } : {}),
            limit: 100,
          },
        })
      : null;
  const local = useEnvironmentQuery(refs("local"));
  const remote = useEnvironmentQuery(refs("remote"));
  const branches = buildBaseRefChoices(
    local.data?.refs.filter((ref) => ref.name !== headRef) ?? [],
    remote.data?.refs ?? [],
  );
  const matches = filterBaseRefChoices(branches, query);
  const refsByName = new Map(
    branches.flatMap((choice) =>
      [choice.local, choice.remote].flatMap((ref) => (ref ? [[ref.name, ref] as const] : [])),
    ),
  );
  const selected = selection.kind === "branch" ? selection.baseRef : null;
  const busy = local.isPending || remote.isPending;
  return (
    <Combobox
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setQuery("");
      }}
      items={[automatic, ...refsByName.keys()]}
      filteredItems={[
        ...(query.trim() ? [] : [automatic]),
        ...matches.flatMap((choice) =>
          [choice.local, choice.remote].flatMap((ref) => (ref ? [ref.name] : [])),
        ),
      ]}
      value={selected ?? automatic}
      onValueChange={(value) => {
        if (value && threadRef)
          useDiffPanelStore
            .getState()
            .selectBranchBaseRef(threadRef, value === automatic ? null : value);
      }}
      autoHighlight
    >
      <ComboboxTrigger
        render={<button type="button" className="cr-compare" />}
        aria-description={gt`Comparing ${{ head: headRef }} against ${{ base: baseRef }}`}
        aria-label={gt`Change comparison target. Currently ${{ base: baseRef }}`}
      >
        <Tooltip>
          <TooltipTrigger render={<span dir="ltr" />}>{baseRef}</TooltipTrigger>
          <TooltipPopup>{baseRef}</TooltipPopup>
        </Tooltip>
        <ArrowLeft size={14} />
        <Tooltip>
          <TooltipTrigger render={<span dir="ltr" />}>{headRef}</TooltipTrigger>
          <TooltipPopup>{headRef}</TooltipPopup>
        </Tooltip>
        <ChevronDown size={13} />
      </ComboboxTrigger>
      <ComboboxPopup
        align="start"
        className="w-[min(356px,calc(100vw-20px))]"
        aria-label={gt`Compare against`}
      >
        <div className="cr-cmp-title">
          <strong>{gt`Compare against`}</strong>
          <button
            type="button"
            onClick={() => {
              setQuery("");
              onOpenChange(false);
            }}
            aria-label={gt`Close comparison menu`}
          >
            <X size={16} />
          </button>
        </div>
        <ComboboxSearchInput
          dir="ltr"
          placeholder={gt`Search refs...`}
          aria-label={gt`Search refs...`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {(local.error || remote.error) && (
          <p className="cr-cmp-message" role="alert">
            {local.error ?? remote.error}
          </p>
        )}
        <ComboboxEmpty>{busy ? gt`Loading branches...` : gt`No matching refs.`}</ComboboxEmpty>
        <ComboboxList>
          {(name: string) => {
            if (name === automatic) {
              return (
                <ComboboxItem
                  key={automatic}
                  value={automatic}
                  aria-label={gt({ context: "compare against the default base ref" })`Automatic`}
                >
                  <Choice
                    icon={GitCompareArrows}
                    label={gt({ context: "compare against the default base ref" })`Automatic`}
                    detail={gt`Default branch`}
                    active={!selected}
                  />
                </ComboboxItem>
              );
            }
            const ref = refsByName.get(name);
            if (!ref) return null;
            return (
              <ComboboxItem key={name} value={name} aria-label={name}>
                <Choice
                  icon={GitBranch}
                  label={name}
                  detail={ref.isRemote ? gt`Remote branch` : gt`Local branch`}
                  active={selected === name}
                />
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function Choice({
  icon: Icon,
  label,
  detail,
  active,
  count,
}: {
  icon: LucideIcon;
  label: string;
  detail: string;
  active: boolean;
  count?: number | undefined;
}) {
  return (
    <span className="cr-cmp-choice">
      <Icon size={17} aria-hidden />
      <span className="min-w-0 flex-1">
        <strong dir="auto">{label}</strong>
        <small dir="auto">{detail}</small>
      </span>
      {count !== undefined && <small>{count}</small>}
      {active && <Check size={16} aria-hidden />}
    </span>
  );
}

function RepositoryPicker({ selected, items, onSelect }: RepositoryChoices) {
  const gt = useGT();
  const name = items.find((item) => item.value === selected)?.name ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<button type="button" className="cr-btn cr-scope cr-repository" />}
        aria-label={gt`Repository: ${{ name }}`}
      >
        <FolderGit2 size={15} />
        <span dir="auto">{name}</span>
        <ChevronDown size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 max-w-72">
        <DropdownMenuRadioGroup value={selected} onValueChange={onSelect}>
          {items.map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value} closeOnClick>
              <span className="flex min-w-0 items-center gap-3">
                <span dir="auto" className="min-w-0 truncate">
                  {item.name}
                </span>
                {item.detail && (
                  <span
                    dir="ltr"
                    className="ms-auto min-w-0 truncate text-xs text-muted-foreground"
                  >
                    {item.detail}
                  </span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CommitLink({ sha, props, onOpen }: { sha: string; props: Props; onOpen?: () => void }) {
  const gt = useGT();
  const openLink = useOpenLink(props.threadRef);
  const url = projectCommitUrl(props.repository, sha);
  const short = sha.slice(0, 7);
  const link = url ? (
    <a
      href={url}
      className="cr-cmp-sha"
      target="_blank"
      rel="noopener noreferrer"
      aria-label={gt`Open commit ${{ sha: short }}`}
      onClick={(event) => {
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
          return;
        event.preventDefault();
        onOpen?.();
        void openLink(url, { event });
      }}
    >
      {short}
    </a>
  ) : (
    <span className="cr-cmp-sha">{short}</span>
  );
  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipPopup>{url ?? sha}</TooltipPopup>
    </Tooltip>
  );
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const target = event.target;
  if (
    !(target instanceof HTMLElement) ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return;
  const input = target instanceof HTMLInputElement;
  const list = event.currentTarget;
  const tabs = target.closest(".cr-cmp-tabs");
  if (tabs && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    const choices = Array.from(tabs.querySelectorAll("button"));
    const previous = (event.key === "ArrowLeft") !== (getComputedStyle(tabs).direction === "rtl");
    const index = choices.findIndex((choice) => choice === target);
    const next = choices[(index + (previous ? -1 : 1) + choices.length) % choices.length];
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
    next?.click();
    return;
  }
  if (input && event.key === "Enter") {
    event.preventDefault();
    list.querySelector<HTMLButtonElement>(".cr-cmp-row button")?.click();
    return;
  }
  if (
    !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) ||
    (input && ["Home", "End"].includes(event.key))
  )
    return;
  const controls = Array.from(
    list.querySelectorAll<HTMLElement>("button:not(:disabled),input,a[href]"),
  );
  const i = controls.indexOf(target);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? controls.length - 1
        : (i + (event.key === "ArrowUp" ? -1 : 1) + controls.length) % controls.length;
  event.preventDefault();
  event.stopPropagation();
  controls[next]?.focus();
}

function ScopePicker({
  props,
  openBase,
  close,
}: {
  props: Props;
  openBase: () => void;
  close: () => void;
}) {
  const gt = useGT(),
    messages = useMessages();
  const { threadRef, selection, turns, commitsQuery, repository } = props;
  const [tab, setTab] = useState<Tab>(
    selection.kind === "branch" || selection.kind === "unstaged" ? "git" : selection.kind,
  );
  const [query, setQuery] = useState("");
  // Keep commit rows still under the pointer while the refresh updates the next menu.
  const [snapshot, freeze] = useState(commitsQuery.data);
  const commits = snapshot ?? commitsQuery.data;
  const tools = useQuietThreadVisibleTurnItems(tab === "tool-call" ? threadRef : null);
  const store = useDiffPanelStore.getState;
  const tabs: Record<Tab, string> = {
    git: gt`Git`,
    turn: gt`Turns`,
    "tool-call": gt`Tools`,
    commit: gt`Commits`,
  };
  const shownTabs = (Object.keys(tabs) as Tab[]).filter(
    (key) => !props.turnDiffsOnly || key === "turn" || key === "tool-call",
  );
  const filter = query.trim().toLocaleLowerCase();
  const searching = tab === "commit" || tab === "tool-call" || (tab === "turn" && turns.length > 4);
  const rows: ReactNode[] = [];
  let status: string | null = null;
  const row = (
    key: string,
    active: boolean,
    choose: () => void,
    content: ReactNode,
    after?: ReactNode,
  ) => {
    rows.push(
      <div className="cr-cmp-row" key={key} data-active={active}>
        <button
          type="button"
          aria-pressed={active}
          onClick={() => {
            choose();
            close();
          }}
        >
          {content}
        </button>
        {after}
      </div>,
    );
  };
  if (threadRef && tab === "git") {
    const base =
      selection.kind === "branch"
        ? props.baseRef
        : (props.rememberedBaseRef ??
          gt({ context: "compare against the default base ref" })`Automatic`);
    const branch = selection.kind === "branch" ? props.headRef : (props.currentBranch ?? "HEAD");
    row(
      "branch",
      selection.kind === "branch",
      () => {
        store().selectGitScope(threadRef, "branch");
        store().setDefaultScope("branch");
      },
      <Choice
        icon={GitBranch}
        active={selection.kind === "branch"}
        label={gt`Branch changes`}
        detail={base + " ← " + branch}
        count={selection.kind === "branch" && !props.incomplete ? props.fileCount : undefined}
      />,
    );
    row(
      "unstaged",
      selection.kind === "unstaged",
      () => {
        store().selectGitScope(threadRef, "unstaged");
        store().setDefaultScope("unstaged");
      },
      <Choice
        icon={FileDiff}
        active={selection.kind === "unstaged"}
        label={gt`Uncommitted changes`}
        detail={gt`Working tree`}
        count={selection.kind === "unstaged" && !props.incomplete ? props.fileCount : undefined}
      />,
    );
  }
  if (threadRef && tab === "turn") {
    for (const [index, turn] of turns.entries()) {
      const label = gt`Turn ${{ count: turn.checkpointTurnCount }}`;
      const title = index === 0 ? gt`Latest turn` : label;
      const time = formatShortTimestamp(turn.completedAt, props.timestampFormat);
      const detail = index === 0 ? label + " · " + time : time;
      if (
        filter &&
        ![
          title,
          detail,
          ...turn.files.map((f) => f.path),
          ...(turn.repositories ?? []).flatMap((r) => [r.name, ...r.files.map((f) => f.path)]),
        ].some((x) => x.toLocaleLowerCase().includes(filter))
      )
        continue;
      const active = selection.kind === "turn" && selection.turnId === turn.runId;
      row(
        turn.runId,
        active,
        () => {
          store().selectTurn(threadRef, turn.runId);
          if (index === 0) store().setDefaultScope("latest-turn");
        },
        <Choice
          icon={MessageSquare}
          active={active}
          label={title}
          detail={detail}
          count={turnChanges(turn).totals.count}
        />,
      );
    }
    if (!turns.length) status = gt`No completed turns yet.`;
  }
  if (threadRef && tab === "tool-call") {
    for (const { sourceThreadId, sourceItemId, item } of tools.toReversed()) {
      if (item.type !== "file_change" || item.status !== "completed") continue;
      const path = formatWorkspaceRelativePath(item.fileName, props.toolCwd);
      if (
        filter &&
        !path.toLocaleLowerCase().includes(filter) &&
        !item.changes?.some((change) => change.path.toLocaleLowerCase().includes(filter))
      )
        continue;
      const active =
        selection.kind === "tool-call" &&
        selection.threadId === sourceThreadId &&
        selection.itemId === sourceItemId;
      const detail =
        formatShortTimestamp(DateTime.formatIso(item.updatedAt), props.timestampFormat) +
        " · " +
        path;
      row(
        sourceThreadId + ":" + sourceItemId,
        active,
        () =>
          store().selectToolCall(threadRef, {
            threadId: sourceThreadId,
            itemId: sourceItemId,
            revision: turnItemDetailRevision(item),
          }),
        <Choice
          icon={FileCode2}
          active={active}
          label={fileBasename(path)}
          detail={detail}
          count={item.changes?.length || 1}
        />,
      );
    }
    if (!filter && !rows.length) status = gt`No completed file edits.`;
  }
  if (threadRef && tab === "commit") {
    const parsed = sourceControlClients.parseCommitUrl(query.trim(), repository?.provider);
    const match =
      parsed &&
      repository &&
      parsed.definition.kind === repository.provider &&
      parsed.definition.isChangeRequestInRepository(repository, parsed.link)
        ? parsed.link.sha.toLowerCase()
        : null;
    if (!props.canReadFiles)
      status = props.fileAccessError ?? gt`This connection cannot read local diffs.`;
    else if (!props.isGitRepo) status = gt`No commits on this branch.`;
    else {
      for (const commit of commits?.commits ?? []) {
        if (
          match
            ? !commit.sha.startsWith(match)
            : !commit.subject.toLocaleLowerCase().includes(filter) && !commit.sha.includes(filter)
        )
          continue;
        const active = selection.kind === "commit" && selection.sha === commit.sha;
        row(
          commit.sha,
          active,
          () => {
            if (active) store().selectGitScope(threadRef, "branch");
            else store().selectCommit(threadRef, commit.sha, props.repositoryPath);
          },
          <Choice
            icon={GitCommitHorizontal}
            active={active}
            label={commit.subject}
            detail={formatRelativeTimeLabel(commit.committedAt, messages)}
          />,
          <CommitLink sha={commit.sha} props={props} onOpen={close} />,
        );
      }
      status =
        commitsQuery.error ??
        (!commits
          ? gt`Loading commits...`
          : !commits.commits.length
            ? gt`No commits on this branch.`
            : commits.truncated && rows.length
              ? gt`${plural(
                  { count: commits.commits.length },
                  {
                    one: part`Showing latest ${{ count: commits.commits.length }} commits`,
                    other: part`Showing latest ${{ count: commits.commits.length }} commits`,
                  },
                )}`
              : null);
    }
  }
  return (
    <div className="cr-cmp-pop" onKeyDown={navigate}>
      <div className="cr-cmp-title">
        <strong>{gt`Compare changes`}</strong>
        <PopoverClose aria-label={gt`Close comparison menu`}>
          <X size={16} />
        </PopoverClose>
      </div>
      <div className="cr-cmp-tabs" role="group" aria-label={gt`Compare changes`}>
        {shownTabs.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => {
              if (tab === key) return;
              if (key === "commit") {
                freeze(commitsQuery.data);
                if (!commitsQuery.isPending) commitsQuery.refresh();
              }
              setQuery("");
              setTab(key);
            }}
          >
            {tabs[key]}
          </button>
        ))}
      </div>
      {searching && (
        <label className="cr-cmp-search">
          <Search size={15} />
          <input
            type="search"
            aria-label={tabs[tab]}
            placeholder={tab === "commit" ? gt`Search by message, SHA or commit URL…` : gt`Search…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      <div className="cr-cmp-results" key={tab}>
        {rows}
        {(status || !rows.length) && (
          <p className="cr-cmp-message" role="status">
            {status ?? gt`No matches. Try a different name.`}
          </p>
        )}
      </div>
      {tab === "git" && props.canSelectBranchBase && (
        <button className="cr-cmp-base" type="button" onClick={openBase}>
          <GitCompareArrows size={16} />
          {gt`Choose base branch`}
          <ChevronRight className="ms-auto" size={15} />
        </button>
      )}
    </div>
  );
}

export function ChangesComparison(props: Props) {
  const gt = useGT();
  const decimal = new Intl.NumberFormat(useFormattingLocale(), { maximumFractionDigits: 1 });
  const [picker, setPickerState] = useState<"scope" | "base" | null>(null);
  const setPicker = (next: "scope" | "base" | null) => {
    setPickerState(next);
    props.onScopePickerOpenChange(next === "scope");
  };
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { selection, stat, fileCount, scopeLabel, canSelectBranchBase } = props;
  const Icon = icons[selection.kind];
  const labels = {
    branch: gt({ context: "git branch" })`Branch`,
    unstaged: gt`Uncommitted`,
    turn: gt({ context: "agent turn" })`Turn`,
    commit: gt({ context: "a git commit" })`Commit`,
    "tool-call": gt`Tool call`,
  };
  const title =
    selection.kind === "tool-call" && props.toolPath
      ? formatWorkspaceRelativePath(props.toolPath, props.toolCwd)
      : scopeLabel;
  const setScope = (open: boolean) => {
    setPicker(open ? "scope" : null);
    if (open && selection.kind === "commit") props.commitsQuery.refresh();
  };
  return (
    <div className="cr-head-text">
      <div className="cr-row cr-heading-title">
        <h1>{gt`Changes`}</h1>
        <Popover open={picker === "scope"} onOpenChange={setScope} modal="trap-focus">
          <PopoverTrigger
            ref={trigger}
            render={<button type="button" className="cr-btn cr-scope" />}
            aria-label={gt`Diff scope: ${{ scope: scopeLabel }}`}
            data-workspace-focus-default
          >
            <Icon size={15} />
            <span>{labels[selection.kind]}</span>
            <ChevronDown size={14} />
          </PopoverTrigger>
          <PopoverPopup
            ref={panel}
            className="w-[min(402px,calc(100vw-20px))]"
            align="start"
            sideOffset={6}
            padding="none"
            aria-label={gt`Compare changes`}
            initialFocus={(kind) =>
              kind === "touch"
                ? false
                : (panel.current?.querySelector<HTMLElement>("input") ??
                  panel.current?.querySelector<HTMLElement>('.cr-cmp-tabs [aria-pressed="true"]') ??
                  true)
            }
            finalFocus={picker !== "base"}
          >
            {picker === "scope" && (
              <ScopePicker
                key={JSON.stringify([
                  props.threadRef?.environmentId,
                  props.threadRef?.threadId,
                  props.rememberedBaseRef,
                ])}
                props={props}
                close={() => setPicker(null)}
                openBase={() => setPicker("base")}
              />
            )}
          </PopoverPopup>
        </Popover>
        {props.repositories && <RepositoryPicker {...props.repositories} />}
      </div>
      <div className="cr-row cr-meta">
        {canSelectBranchBase ? (
          <BasePicker
            props={props}
            open={picker === "base"}
            onOpenChange={(open) => setPicker(open ? "base" : null)}
          />
        ) : selection.kind === "commit" ? (
          <div className="cr-compare cr-cmp-commit">
            {props.commitParent && (
              <>
                <span>{props.commitParent.slice(0, 7)}</span>
                <ArrowLeft size={14} />
              </>
            )}
            <CommitLink sha={selection.sha} props={props} />
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={gt`Change comparison`}
              aria-description={title}
              onClick={() => trigger.current?.click()}
            >
              <ChevronDown size={13} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="cr-compare"
            aria-haspopup="dialog"
            aria-label={gt`Change comparison`}
            aria-description={title}
            onClick={() => trigger.current?.click()}
          >
            {selection.kind === "unstaged" ? (
              <>
                <span>HEAD</span>
                <ArrowLeft size={14} />
                <span>{gt`Working tree`}</span>
              </>
            ) : (
              <span dir="auto">{selection.kind === "tool-call" ? fileBasename(title) : title}</span>
            )}
            <ChevronDown size={13} />
          </button>
        )}
        {fileCount > 0 && (
          <>
            <i aria-hidden />
            <span>
              {props.incomplete ? "≥ " : ""}
              {gt`${plural(
                { count: fileCount },
                {
                  one: part`${{ count: fileCount }} file`,
                  other: part`${{ count: fileCount }} files`,
                },
              )}`}
            </span>
            <span
              role="group"
              className="cr-counts"
              aria-label={gt`${{ additions: stat.additions }} additions, ${{ deletions: stat.deletions }} deletions`}
            >
              {stat.additions > 0 && (
                <span>+{formatCompactDiffCount(stat.additions, decimal)}</span>
              )}
              {stat.deletions > 0 && <em>−{formatCompactDiffCount(stat.deletions, decimal)}</em>}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
