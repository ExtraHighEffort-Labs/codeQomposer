import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isProviderDriverKind,
  type ModelComparisonApplied,
  type ModelComparisonReview,
  type ModelComparisonReviewInput,
} from "@t3tools/contracts";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  EyeIcon,
  FileDiffIcon,
  GitBranchIcon,
  CheckIcon,
  LockIcon,
  MonitorIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useServerConfigs } from "~/state/entities";
import { modelComparisonEnvironment } from "~/state/modelComparison";
import { useAtomCommand } from "~/state/use-atom-command";
import { useWorktreeCleaned } from "./ComparisonResultStatus";
import type { Comparison } from "./modelComparison.logic";
import type { ComparisonRow } from "./modelComparisonTypes";
import { comparisonDiffLines } from "./ModelComparisonReviewPane.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import "./ModelComparisonReviewPane.css";

interface ReviewProps {
  group: Comparison;
  row: ComparisonRow;
  prompt: string;
  onClose: () => void;
  onApplied: (result: ModelComparisonApplied) => void;
}

type ReviewFile = ModelComparisonReview["files"][number];

function Counts({ file }: { file: ReviewFile }) {
  return (
    <span data-cq-review-counts="">
      {file.additions !== null && <span data-kind="added">+{file.additions}</span>}
      {file.deletions !== null && <span data-kind="removed">−{file.deletions}</span>}
    </span>
  );
}

function FileReview({ review }: { review: ModelComparisonReview }) {
  const gt = useGT();
  const [selected, setSelected] = useState(0);
  const file = review.files[selected];
  const local = new Set(review.localChanges);
  return (
    <div data-cq-review-body="">
      <div data-cq-review-files="">
        <strong>
          {gt`${plural(
            { count: review.files.length },
            {
              one: part`${n} file`,
              other: part`${n} files`,
            },
          )}`}
        </strong>
        {review.files.map((item, index) => (
          <button
            key={item.path}
            type="button"
            aria-pressed={index === selected}
            onClick={() => setSelected(index)}
          >
            {local.has(item.path) ? (
              <LockIcon aria-label={gt`Local changes`} />
            ) : (
              <FileDiffIcon aria-hidden />
            )}
            <bdi>{item.path}</bdi>
            <Counts file={item} />
          </button>
        ))}
      </div>
      <div data-cq-review-detail="" key={file?.path}>
        {local.size > 0 && (
          <details open data-cq-review-local="">
            <summary>{gt`Local changes in the destination (${{ count: local.size }})`}</summary>
            {review.localChanges.map((path) => (
              <div key={path}>
                <bdi>{path}</bdi>
              </div>
            ))}
          </details>
        )}
        {file && (
          <>
            <div data-cq-review-file="">
              <FileDiffIcon aria-hidden />
              <bdi>{file.path}</bdi>
              <Counts file={file} />
            </div>
            {file.diff ? (
              <pre tabIndex={0} aria-label={gt`Diff for ${{ path: file.path }}`}>
                {comparisonDiffLines(file.diff).map((line, index, lines) => (
                  <span key={line.index} data-kind={line.kind}>
                    <i aria-hidden>{line.before}</i>
                    <i aria-hidden>{line.after}</i>
                    {line.text}
                    {index < lines.length - 1 ? "\n" : null}
                  </span>
                ))}
              </pre>
            ) : (
              <p>{gt`Diff unavailable`}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ModelComparisonReviewPane(props: ReviewProps) {
  const gt = useGT();
  const { row, group } = props;
  const [revision, setRevision] = useState(0);
  const readable = useAtomValue(
    modelComparisonEnvironment.review.permissionAtom(group.environmentId),
  );
  const cleaned = useWorktreeCleaned(row);
  const archived = Boolean(row.shell?.archivedAt);
  if (!readable || archived || cleaned || !group.baseCommit || row.result?.status !== "completed") {
    return (
      <div data-cq-review="">
        <p role="status">
          {!readable
            ? gt`You don’t have permission to review changes.`
            : archived
              ? gt`This result is archived. Unarchive it to use its changes.`
              : cleaned
                ? gt`This result’s worktree was cleaned up. Send a message in its chat to bring the files back.`
                : !group.baseCommit
                  ? gt`The starting commit wasn’t saved for this comparison.`
                  : gt`Only completed runs can be reviewed.`}
        </p>
        <button type="button" onClick={props.onClose}>
          {gt`Back to preview`}
        </button>
      </div>
    );
  }
  const input = {
    projectId: group.projectId,
    threadId: row.run.threadId,
    runId: row.result.runId,
    baseCommit: group.baseCommit,
  };
  return (
    <ReviewSession
      key={JSON.stringify([group.environmentId, input, revision])}
      {...props}
      input={input}
      refresh={() => setRevision((value) => value + 1)}
    />
  );
}

function ReviewSession({
  group,
  row,
  prompt,
  onClose,
  onApplied,
  input,
  refresh,
}: ReviewProps & { input: ModelComparisonReviewInput; refresh: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = group;
  const environment = useServerConfigs().get(environmentId)?.environment.label ?? environmentId;
  const { entry, agent, run } = row;
  const driver =
    entry?.driverKind ?? (isProviderDriverKind(run.instanceId) ? run.instanceId : null);
  const read = useAtomCommand(modelComparisonEnvironment.review, { reportFailure: false });
  const apply = useAtomCommand(modelComparisonEnvironment.apply, { reportFailure: false });
  const writable = useAtomValue(modelComparisonEnvironment.apply.permissionAtom(environmentId));
  const [review, setReview] = useState<ModelComparisonReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const load = useEffectEvent((signal: AbortSignal) => read({ environmentId, input }, { signal }));
  const receive = useEffectEvent((result: Awaited<ReturnType<typeof read>>) => {
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) || gt`Could not load the changes.`,
      );
    } else setReview(result.value);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each keyed session requests one fresh checkout snapshot.
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then((result) => {
      if (!controller.signal.aborted) receive(result);
    });
    return () => controller.abort();
  }, []);
  const blocked =
    error ??
    review?.blocked ??
    (review && !review.files.length
      ? gt`There are no changes to apply.`
      : review &&
          (!review.destination.trim() ||
            !review.branch.trim() ||
            !review.head.trim() ||
            review.head !== input.baseCommit ||
            !review.token.trim() ||
            review.files.some((file) => !file.diff.trim()))
        ? gt`The review is incomplete. Refresh to check again.`
        : !writable
          ? gt`You don’t have permission to apply changes.`
          : null);
  async function confirm() {
    if (!review || blocked !== null || applying) return;
    setApplying(true);
    const result = await apply({ environmentId, input: { ...input, token: review.token } });
    if (result._tag === "Failure") {
      setError(
        gt`Apply wasn’t confirmed. Refresh and review the destination again. ${{ reason: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "" }}`,
      );
      setReview(null);
      setApplying(false);
      return;
    }
    onApplied(result.value);
  }
  return (
    <section data-cq-review="" aria-label={gt`Review changes`}>
      <div data-cq-review-tools="">
        <button
          type="button"
          aria-label={gt`Refresh review`}

          disabled={applying}
          onClick={refresh}
        >
          <RefreshCwIcon aria-hidden />
        </button>
        <strong>{row.label}</strong>
        <button type="button" disabled={applying} onClick={onClose}>
          <EyeIcon aria-hidden />
          {gt`Preview`}
        </button>
        <span>
          <FileDiffIcon aria-hidden />
          {gt`Changes`}
        </span>
      </div>
      <div data-cq-review-panel="">
        <header>
          <h3>
            {driver && (
              <ProviderInstanceIcon
                driverKind={driver}
                displayName={agent}
                accentColor={entry?.accentColor}
                acpRegistryAgentId={entry?.acpRegistryAgentId}
                acpRegistryIconUrl={entry?.acpRegistryIconUrl}
                className="size-5"
                iconClassName="size-full"
              />
            )}
            {gt`Use ${{ agent }}’s result`}
          </h3>
          {review && (
            <div data-cq-review-target="">
              <GitBranchIcon aria-hidden />
              {gt`Into`} <bdi>{review.branch}</bdi>
              <code>{review.head.slice(0, 8)}</code>
              <MonitorIcon aria-hidden />
              <bdi>{environment}</bdi>
              <code>{review.destination}</code>
            </div>
          )}
          <div data-cq-review-target="">
            {gt`From`} <bdi>{row.shell?.branch ?? row.run.threadId}</bdi>
            {gt`Base`} <code>{input.baseCommit.slice(0, 8)}</code>
          </div>
          {row.shell?.latestRun && row.shell.latestRun.runId !== input.runId && (
            <p>
              {gt`These are the files from the comparison. Changes from later messages in this chat are not included.`}
            </p>
          )}
          {prompt && (
            <div data-cq-review-prompt="">
              <MessagesSquareIcon aria-hidden />
              {gt`From chat`}
              <strong>{prompt}</strong>
            </div>
          )}
        </header>
        {review ? (
          <FileReview review={review} />
        ) : (
          !error && <p role="status">{gt`Checking the destination and loading changes…`}</p>
        )}
        <footer>
          <div role="status">
            <ShieldCheckIcon aria-hidden />
            {applying
              ? gt`Applying changes…`
              : blocked !== null
                ? blocked || gt`Apply is blocked.`
                : gt`Nothing changes until you apply`}
          </div>
          <button type="button" disabled={applying} onClick={onClose}>
            {gt`Not now`}
          </button>
          {review && (
            <button
              type="button"
              data-cq-review-apply=""
              disabled={applying || blocked !== null}
              onClick={() => void confirm()}
            >
              <CheckIcon aria-hidden />
              {gt`Apply ${plural(
                { count: review.files.length },
                {
                  one: part`${n} file`,
                  other: part`${n} files`,
                },
              )} to ${{ branch: review.branch }}`}
            </button>
          )}
        </footer>
      </div>
    </section>
  );
}
