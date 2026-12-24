import { isProviderDriverKind, type ThreadId } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  EyeIcon,
  FileDiffIcon,
  GitBranchIcon,
  Columns2Icon,
  MessageSquareIcon,
  MonitorIcon,
  Undo2Icon,
} from "lucide-react";
import { useState } from "react";
import { useHeldPreviewVersions, usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Button } from "../ui/button";
import { ComparisonResultStatus } from "./ComparisonResultStatus";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ModelPreviewLaunch } from "./ModelPreviewLaunch";
import { ReplyMarkdown } from "./ReplyMarkdown";
import { agentBesideModel } from "./modelComparison.logic";
import type { ComparisonPin, ComparisonRow } from "./modelComparisonTypes";
import type { ModelResult } from "./modelResult.logic";
import "./ModelComparisonReplies.css";

interface RepliesProps {
  rows: readonly ComparisonRow[];
  active: ThreadId;
  picked: ThreadId | null;
  compact: boolean;
  prompt: string;
  pins: readonly ComparisonPin[];
  onActive: (id: ThreadId) => void;
  onPick: (id: ThreadId | null) => void;
  onOpen: (id: ThreadId, destination: "chat" | "changes" | "preview") => void;
}

function progress(gt: ReturnType<typeof useGT>, result: ModelResult | null) {
  switch (result?.status) {
    case "completed":
      return gt`Completed`;
    case "waiting":
      return gt`Waiting`;
    case "rolled_back":
      return gt`Rolled back`;
    case "failed":
      return gt`Failed`;
    case "cancelled":
      return gt`Cancelled`;
    case "interrupted":
      return gt`Interrupted`;
    case "running":
      return gt`Running`;
    case "preparing":
    case "starting":
      return gt`Starting…`;
    case "queued":
      return gt`Queued`;
    default:
      return gt`Result unavailable`;
  }
}

function Evidence({ result }: { result: ModelResult }) {
  const gt = useGT();
  const { files, filesReported, moreFiles, checks, inputTokens, outputTokens, elapsedMs } = result;
  const count = files.length + moreFiles;
  return (
    <>
      <div className="flex flex-wrap gap-x-3">
        <span>
          {gt`Input tokens`} {inputTokens?.toLocaleString() ?? gt`Unknown`}
        </span>
        <span>
          {gt`Output tokens`} {outputTokens?.toLocaleString() ?? gt`Unknown`}
        </span>
        <span>{gt`Cost unknown`}</span>
        <span>
          {elapsedMs === null ? gt`Time unknown` : gt`${{ seconds: elapsedMs / 1000 }} s`}
        </span>
      </div>
      {filesReported && count === 0 && <p>{gt`No file changes reported.`}</p>}
      {!filesReported && <p>{gt`Files not reported`}</p>}
      {files.map((file) => (
        <div key={file.path}>
          <code>{file.path}</code>{" "}
          <span className="text-success-foreground">+{file.additions ?? "?"}</span>{" "}
          <span className="text-destructive-foreground">−{file.deletions ?? "?"}</span>
        </div>
      ))}
      {moreFiles > 0 && <p>{gt`${{ count: moreFiles }} more files omitted`}</p>}
      {!checks.length && <p>{gt`No checks reported`}</p>}
      {checks.map((check) => (
        <div key={check.name}>
          <strong className={check.status === "failed" ? "text-destructive-foreground" : undefined}>
            {check.status === "passed"
              ? gt`Passed`
              : check.status === "failed"
                ? gt`Failed`
                : gt`Unknown`}
          </strong>{" "}
          <code>{check.name}</code>
        </div>
      ))}
    </>
  );
}

function Summary({ result }: { result: ModelResult }) {
  const gt = useGT();
  const { files, filesReported, moreFiles, checks } = result;
  const count = files.length + moreFiles;
  const passed = checks.filter((check) => check.status === "passed").length;
  const failed = checks.filter((check) => check.status === "failed").length;
  const unknown = checks.length - passed - failed;
  const totals =
    filesReported &&
    count > 0 &&
    !moreFiles &&
    files.every((file) => file.additions !== null && file.deletions !== null);
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-2xs text-muted-foreground">
      <FileDiffIcon size={12} />
      <span>
        {!filesReported ? gt`Files unknown` : count === 1 ? gt`1 file` : gt`${{ count }} files`}
      </span>
      {totals && (
        <>
          <span className="text-success-foreground">
            +{files.reduce((sum, file) => sum + (file.additions ?? 0), 0)}
          </span>
          <span className="text-destructive-foreground">
            −{files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)}
          </span>
        </>
      )}
      {!checks.length && <span>{gt`Checks unknown`}</span>}
      {passed > 0 && <span>{gt`${{ count: passed }} passed`}</span>}
      {failed > 0 && (
        <strong className="text-destructive-foreground">{gt`${{ count: failed }} failed`}</strong>
      )}
      {unknown > 0 && <span>{gt`${{ count: unknown }} unknown`}</span>}
    </span>
  );
}

function Reply({
  row,
  active,
  picked,
  compact,
  pins,
  onActive,
  onPick,
  onOpen,
}: Omit<RepliesProps, "prompt" | "rows"> & { row: ComparisonRow }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { run, result, agent, model, entry, version } = row;
  const beside = agentBesideModel(agent, model);
  const id = run.threadId;
  const selected = picked === id;
  const visible = active === id;
  const driver =
    entry?.driverKind ?? (isProviderDriverKind(run.instanceId) ? run.instanceId : null);
  const { src } = usePreviewVersionImage(row.ref, version?.id ?? null);
  useHeldPreviewVersions(row.ref.environmentId, version ? [version.id] : []);
  const seconds = result?.elapsedMs == null ? null : Math.round(result.elapsedMs / 1000);
  const tokens =
    result?.inputTokens == null || result.outputTokens === null
      ? null
      : result.inputTokens + result.outputTokens;
  const view = (
    <Button size="xs" variant={visible ? "default" : "outline"} onClick={() => onActive(id)}>
      <EyeIcon />
      {visible ? gt`In preview` : gt`View`}
    </Button>
  );
  const identity = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
      {driver && (
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={agent}
          accentColor={entry?.accentColor}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl}
          className="size-4"
          iconClassName="size-full"
        />
      )}
      {beside === null ? (
        <strong>{model}</strong>
      ) : (
        <>
          <strong>{beside}</strong>
          <span className="text-muted-foreground">{model}</span>
        </>
      )}
      {result?.status !== "completed" && <strong>{progress(gt, result)}</strong>}
      {selected && (
        <span className="rounded bg-foreground px-1.5 py-0.5 text-2xs text-background">
          {gt`Picked`}
        </span>
      )}
    </span>
  );
  return (
    <article aria-label={row.label} className="min-w-0 text-sm wrap-anywhere">
      {!compact && (
        <div className="mb-2">
          {identity}
          {!expanded && !picked && result?.answer && (
            <p className="mt-1.5 line-clamp-3 leading-relaxed">{result.answer}</p>
          )}
        </div>
      )}
      <div data-cq-reply-card="" data-active={visible} data-picked={selected}>
        <div className="flex flex-wrap items-center gap-2 p-1.5">
          <button
            type="button"
            className="relative shrink-0 cursor-pointer rounded-md bg-muted"
            aria-label={gt`View ${{ name: row.label }}`}
            onClick={() => onActive(id)}
          >
            {src ? (
              <img
                src={src}
                alt=""
                className={
                  compact
                    ? "h-9 w-14 rounded-md object-cover object-top"
                    : "h-13 w-21 rounded-md object-cover object-top"
                }
              />
            ) : (
              <MonitorIcon className="m-2 size-5 text-muted-foreground" />
            )}
            {version && compact && (
              <span className="absolute top-0 left-0 rounded bg-black/80 px-1 text-3xs text-white">
                v{version.version}
              </span>
            )}
          </button>
          <button
            type="button"
            className="min-w-24 flex-1 cursor-pointer text-left"
            aria-expanded={expanded}
            aria-label={gt`Full reply and evidence for ${{ name: row.label }}`}
            onClick={() => setExpanded(!expanded)}
          >
            {compact ? (
              identity
            ) : (
              <span className="block truncate font-serif text-sm font-semibold">
                {row.shell?.branch ?? progress(gt, result)}
              </span>
            )}
            <span className="flex items-center gap-1">
              {result && <Summary result={result} />}
              <ChevronDownIcon
                size={13}
                className={expanded ? "shrink-0 rotate-180" : "shrink-0"}
              />
            </span>
          </button>
          {pins.map(
            (pin, index) =>
              pin.threadId === id &&
              pin.versionId === version?.id && (
                <span key={pin.id} className="rounded-full bg-you px-1.5 text-2xs text-you-ink">
                  {index + 1}
                </span>
              ),
          )}
          {compact && view}
        </div>
        {expanded && (
          <div className="space-y-2 border-t border-border p-2 text-xs leading-relaxed">
            {result?.answer ? (
              <div data-cq-reply-markdown="">
                <ReplyMarkdown text={result.answer} />
              </div>
            ) : (
              <p>{gt`No final reply available.`}</p>
            )}
            {result && <Evidence result={result} />}
            <div className="flex flex-wrap gap-1">
              <Button size="xs" variant="outline" onClick={() => onOpen(id, "changes")}>
                {gt`Open changes`}
              </Button>
              <Button size="xs" variant="outline" onClick={() => onOpen(id, "preview")}>
                {gt`Open preview`}
              </Button>
            </div>
          </div>
        )}
        <ComparisonResultStatus row={row} />
        {(!compact || expanded) && (
          <div className="flex flex-wrap items-center gap-x-2 border-t border-border px-1.5 py-1 text-2xs text-muted-foreground">
            {!compact && (
              <>
                <span className="inline-flex items-center gap-1">
                  <ClockIcon size={12} />
                  {seconds === null
                    ? gt`Time unknown`
                    : gt`${{ minutes: Math.floor(seconds / 60) }}m ${{ seconds: String(seconds % 60).padStart(2, "0") }}s`}
                </span>
                {tokens === null
                  ? gt`Usage unknown`
                  : gt`${{ count: tokens.toLocaleString() }} tokens`}
                <span>{gt`Cost unknown`}</span>
              </>
            )}
            <div className="ml-auto flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="ghost"
                aria-label={gt`Open chat for ${{ name: row.label }}`}
                title={gt`Open chat`}
                onClick={() => onOpen(id, "chat")}
              >
                <MessageSquareIcon />
              </Button>
              {(selected || result?.status === "completed") && (
                <Button size="xs" variant="ghost" onClick={() => onPick(selected ? null : id)}>
                  {selected ? (
                    <>
                      <Undo2Icon />
                      {gt`Unpick`}
                    </>
                  ) : (
                    <>
                      <CheckIcon />
                      {gt`Pick`}
                    </>
                  )}
                </Button>
              )}
              {!compact && view}
            </div>
          </div>
        )}
      </div>
      <ModelPreviewLaunch row={row} onOpen={() => onOpen(id, "preview")} />
    </article>
  );
}

export function ModelComparisonReplies({
  rows,
  prompt,
  branch,
  commit,
  ...props
}: RepliesProps & { branch: string; commit: string | null }) {
  const gt = useGT();
  return (
    <div className={props.compact ? "space-y-2" : "space-y-5"}>
      <div>
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-foreground px-3.5 py-2.5 text-sm leading-5 whitespace-pre-wrap text-background wrap-anywhere">
          {prompt || gt`Prompt unavailable`}
        </p>
        {!props.compact && (
          <div data-cq-reply-origin="">
            <span>
              <Columns2Icon aria-hidden size={12} />
              {gt`${plural(
                { count: rows.length },
                {
                  one: part`${n} model`,
                  other: part`${n} models`,
                },
              )}`}
            </span>
            <span>
              <GitBranchIcon aria-hidden size={12} />
              <bdi className="truncate">{branch}</bdi>
              {commit && <code>{commit.slice(0, 7)}</code>}
            </span>
          </div>
        )}
      </div>
      {rows.map((row) => (
        <Reply key={row.run.threadId} row={row} {...props} />
      ))}
    </div>
  );
}
