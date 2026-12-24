import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowRightIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  FileCodeIcon,
  GitCommitHorizontalIcon,
  MessagesSquareIcon,
  SearchIcon,
  ShieldCheckIcon,
  CornerDownLeftIcon,
  CodeXmlIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { getRenderablePatch, resolveFileDiffPath } from "~/lib/diffRendering";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import type { PullRequestDetailTab } from "~/rightPanelStore";

export function PullRequestJump({
  detail,
  reference,
  environmentId,
  onFile,
  onCommit,
  onTab,
}: {
  detail: PullRequestDetailView;
  reference: PullRequestRef;
  environmentId: EnvironmentId;
  onFile: (path: string) => void;
  onCommit: (oid: string) => void;
  onTab: (tab: PullRequestDetailTab) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const needle = query.trim().toLowerCase();
  const requested = needle.length > 0;
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  // Read the same first page as Code only once the reader asks to search it.
  const diff = useEnvironmentQuery(
    requested ? pullRequestEnvironment.diff({ environmentId, input: { ...reference } }) : null,
  );
  const parsed = getRenderablePatch(diff.data?.patch);
  const names = parsed?.kind === "files" ? parsed.files.map(resolveFileDiffPath) : [];
  const paths = Array.from(
    new Set([...names, ...(diff.data?.omittedFileStats ?? []).map((file) => file.path)]),
  );
  const entries = [
    ...paths.map((path) => ({
      id: "file:" + path,
      Icon: FileCodeIcon,
      label: path.split("/").at(-1) ?? path,
      hint: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
      activate: () => onFile(path),
    })),
    {
      id: "code",
      Icon: CodeXmlIcon,
      label: gt`Changed files`,
      hint: String(detail.changedFiles),
      activate: () => onTab("code"),
    },
    {
      id: "timeline",
      Icon: MessagesSquareIcon,
      label: gt({ context: "pull request tab" })`Timeline`,
      hint: String(detail.commentCount),
      activate: () => onTab("timeline"),
    },
    {
      id: "checks",
      Icon: ShieldCheckIcon,
      label: gt({ context: "CI checks section" })`Checks`,
      hint: String(detail.checks.length),
      activate: () => onTab("checks"),
    },
    ...detail.commits.map((commit) => ({
      id: "commit:" + commit.oid,
      Icon: GitCommitHorizontalIcon,
      label: commit.messageHeadline,
      hint: commit.oid.slice(0, 7),
      activate: () => onCommit(commit.oid),
    })),
  ];
  const matches = needle
    ? entries.filter((item) =>
        (item.hint + " " + item.label + " " + item.id).toLowerCase().includes(needle),
      )
    : entries.slice(0, 3);
  const selected = Math.min(cursor, Math.max(0, matches.length - 1));
  const options = useRef<HTMLDivElement>(null);
  const placeholder = gt`Find a file or commit…`;
  return (
    <section className="cq-pr-jump" aria-label={gt`Jump to`}>
      <div className="cq-pr-scene">
        <svg aria-hidden preserveAspectRatio="none" viewBox="0 0 780 209" fill="none">
          <g stroke="currentColor" strokeWidth=".75">
            {Array.from({ length: 24 }, (_, i) => i * 7).map((y) => (
              <path
                key={y}
                opacity={0.48 - (y * 0.012) / 7}
                transform={`translate(0 ${y})`}
                d="M-20 46 C85 -80 146 163 266 59 S540 75 625 32 S739 66 807 -34"
              />
            ))}
          </g>
        </svg>
        <span className="cq-pr-sun" />
        <div className="cq-pr-live">
          <SearchIcon aria-hidden size={13} />
          {gt`Jump to`}
        </div>
        <div className="cq-pr-spot">
          <div>
            <SearchIcon aria-hidden size={16} />
            <input
              ref={input}
              type="text"
              role="combobox"
              autoComplete="off"
              aria-autocomplete="list"
              aria-label={placeholder}
              aria-controls={list}
              aria-expanded
              aria-activedescendant={matches.length ? list + "-" + selected : undefined}
              placeholder={placeholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setCursor(0);
                options.current?.scrollTo(0, 0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
                  return;
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                  setCursor(0);
                  return;
                }
                if (!matches.length) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next =
                    (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) %
                    matches.length;
                  setCursor(next);
                  options.current?.children[next]?.scrollIntoView({ block: "nearest" });
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  matches[selected]?.activate();
                }
              }}
            />
            {query ? (
              <button
                type="button"
                aria-label={gt`Clear search`}
                onClick={() => {
                  setQuery("");
                  setCursor(0);
                  input.current?.focus();
                }}
              >
                <XIcon size={14} />
              </button>
            ) : null}
          </div>
          <div
            ref={options}
            id={list}
            role="listbox"
            aria-label={gt`Jump to`}
            aria-busy={requested && diff.isPending}
          >
            {matches.map(({ id, Icon, label, hint, activate }, i) => (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                aria-posinset={i + 1}
                aria-setsize={matches.length}
                aria-selected={i === selected}
                id={list + "-" + i}
                key={id}
                onClick={activate}
              >
                <Icon aria-hidden size={15} />
                <span>{label}</span>
                <small>{hint}</small>
                {i === selected ? <CornerDownLeftIcon aria-hidden size={12} /> : null}
              </button>
            ))}
          </div>
          {!matches.length ? (
            <p role="status">{diff.isPending ? gt`Loading…` : gt`No matches`}</p>
          ) : null}
        </div>
      </div>
      <footer>
        <span>
          {requested && (diff.error || diff.data?.nextCursor || diff.data?.truncated) ? (
            gt`Open Code to see more files`
          ) : (
            <>
              <ArrowUpIcon size={13} aria-hidden />
              <ArrowDownIcon size={13} aria-hidden />
              {gt`Navigate`}
              <CornerDownLeftIcon aria-hidden size={13} />
              {gt({ context: "verb" })`Open`}
            </>
          )}
        </span>
        <button type="button" onClick={() => onTab("code")}>
          {gt`View code`}
          <ArrowRightIcon aria-hidden size={14} />
        </button>
      </footer>
    </section>
  );
}
