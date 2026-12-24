import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, VcsStagedReview } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { GitCommitHorizontalIcon } from "lucide-react";
import { useId, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import {
  isCurrentStagedTarget,
  matchesStagedTarget,
  stagedCommitRequest,
  type StagedTarget,
} from "./WorkspaceGitFooter.logic";

type Session =
  | { phase: "loading"; target: StagedTarget }
  | { phase: "ready"; target: StagedTarget; review: VcsStagedReview }
  | { phase: "committing" }
  | { phase: "failed"; reason: string };

export function WorkspaceGitReview({
  environmentId,
  environmentLabel,
  target,
  fallbackFocus,
  showControls,
  message,
  onMessage,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  environmentLabel: string;
  target: StagedTarget | null;
  fallbackFocus: RefObject<HTMLElement | null>;
  showControls: boolean;
  message: string;
  onMessage: Dispatch<SetStateAction<string>>;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canPreview = useAtomValue(vcsEnvironment.previewStaged.permissionAtom(environmentId));
  const canCommit = useAtomValue(vcsEnvironment.commitStaged.permissionAtom(environmentId));
  const previewStaged = useAtomCommand(vcsEnvironment.previewStaged, { reportFailure: false });
  const commitStaged = useAtomCommand(vcsEnvironment.commitStaged, { reportFailure: false });
  const [session, setSession] = useState<Session | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [committed, setCommitted] = useState<string | null>(null);
  const committing = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const messageId = useId();
  const allowed = canPreview && canCommit;
  const stale = gt`This review is out of date. Refresh Git status and review again.`;
  const denied = gt`Review requires file read and source control write access.`;
  // Discard the token even if the previous branch or permissions later return.
  if (session && "target" in session && !isCurrentStagedTarget(session.target, target, allowed)) {
    setSession({ phase: "failed", reason: allowed ? stale : denied });
  }

  async function openReview() {
    if (!allowed || !target || session) return;
    const loading: Session = { phase: "loading", target };
    setSession(loading);
    setConfirmed(false);
    setCommitted(null);
    const result = await previewStaged({ environmentId, input: { cwd: target.cwd } });
    const next: Session =
      result._tag === "Failure"
        ? {
            phase: "failed",
            reason:
              thrownErrorMessage(squashAtomCommandFailure(result), m) ??
              gt`Couldn’t load staged changes.`,
          }
        : matchesStagedTarget(target, result.value)
          ? { phase: "ready", target, review: result.value }
          : { phase: "failed", reason: stale };
    setSession((current) => (current === loading ? next : current));
    if (next.phase === "failed") onRefresh();
  }

  const ready = session?.phase === "ready" && allowed ? session : null;
  const pending = session?.phase === "committing";
  async function confirm() {
    if (!ready || committing.current || !isCurrentStagedTarget(ready.target, target, allowed))
      return;
    const request = stagedCommitRequest(ready.target, ready.review, message, confirmed);
    if (!request) return;
    committing.current = true;
    setSession({ phase: "committing" });
    const result = await commitStaged(request);
    committing.current = false;
    onRefresh();
    if (result._tag === "Failure" || !result.value.commit.trim()) {
      setSession({
        phase: "failed",
        reason: gt`Commit wasn’t confirmed. Check Git history and review again before retrying. ${{
          reason:
            result._tag === "Failure"
              ? (thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "")
              : "",
        }}`,
      });
      return;
    }
    setCommitted(result.value.commit);
    onMessage((current) => (current === message ? "" : current));
    setSession(null);
  }

  return (
    <>
      {committed && (
        <p role="status" className="mt-1 text-diff-addition-foreground">
          {gt`Created commit ${{ commit: committed.slice(0, 12) }}`}
        </p>
      )}
      {showControls && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-44">
            <label htmlFor={messageId} className="mb-1 block font-medium">
              <T>Commit message</T>
            </label>
            <Textarea
              id={messageId}
              size="sm"
              rows={1}
              placeholder={gt`Summarize the staged changes`}
              value={message}
              maxLength={10_000}
              disabled={!allowed || pending}
              onChange={(event) => onMessage(event.target.value)}
            />
          </div>
          <Button
            ref={trigger}
            size="sm"
            disabled={!allowed || !target || pending}
            onClick={() => void openReview()}
          >
            <GitCommitHorizontalIcon aria-hidden />
            <T>Review commit</T>
          </Button>
          {!allowed && <p className="basis-full text-muted-foreground">{denied}</p>}
        </div>
      )}
      <Dialog
        open={session !== null}
        onOpenChange={(open) => {
          if (!open && !committing.current) setSession(null);
        }}
      >
        <DialogPopup
          className="max-w-3xl"
          showCloseButton={false}
          finalFocus={() =>
            trigger.current && !trigger.current.disabled ? trigger.current : fallbackFocus.current
          }
        >
          <DialogHeader>
            <DialogTitle>
              <T>Review commit</T>
            </DialogTitle>
            <DialogDescription>
              <T>Only staged changes will be committed locally.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {session?.phase === "loading" && (
              <p role="status">
                <T>Loading staged changes…</T>
              </p>
            )}
            {pending && (
              <p role="status">
                <T>Committing staged changes…</T>
              </p>
            )}
            {session?.phase === "failed" && (
              <p role="alert" className="wrap-anywhere text-destructive">
                {allowed ? session.reason : denied}
              </p>
            )}
            {ready && (
              <>
                <div className="space-y-1 text-sm wrap-anywhere">
                  <p>
                    <bdi>{environmentLabel}</bdi> ·{" "}
                    <strong>
                      <bdi>{ready.review.branch}</bdi>
                    </strong>
                  </p>
                  <p className="font-mono text-xs">
                    <bdi>{ready.review.cwd}</bdi>
                  </p>
                  <p className="font-mono text-xs text-muted-foreground">
                    HEAD {ready.review.head}
                  </p>
                </div>
                <div>
                  <h3 className="mb-1 text-sm font-medium">
                    {gt`${{ count: ready.review.paths.length }} staged`}
                  </h3>
                  <ul className="mb-2 font-mono text-xs wrap-anywhere">
                    {ready.review.paths.map((path) => (
                      <li key={path}>
                        <bdi>{path}</bdi>
                      </li>
                    ))}
                  </ul>
                  <pre
                    role="region"
                    aria-label={gt`Staged diff`}
                    tabIndex={0}
                    className="max-h-[40dvh] overflow-auto rounded-lg border bg-background p-3 font-mono text-xs leading-5 select-text focus-visible:outline-ring"
                  >
                    <code>{ready.review.patch}</code>
                  </pre>
                </div>
                <div>
                  <label htmlFor={messageId + "-review"} className="mb-1 block text-sm font-medium">
                    <T>Commit message</T>
                  </label>
                  <Textarea
                    id={messageId + "-review"}
                    size="sm"
                    required
                    rows={2}
                    maxLength={10_000}
                    value={message}
                    placeholder={gt`Summarize the staged changes`}
                    onChange={(event) => {
                      setConfirmed(false);
                      onMessage(event.target.value);
                    }}
                  />
                </div>
                {ready.target.isDefault && (
                  <label className="flex items-center gap-2 text-sm font-medium wrap-anywhere text-warning">
                    <Checkbox checked={confirmed} onCheckedChange={setConfirmed} />
                    {gt`Commit directly to the default branch “${{ branch: ready.review.branch }}”`}
                  </label>
                )}
              </>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setSession(null)}>
              <T>Back to changes</T>
            </Button>
            {ready && (
              <Button
                size="sm"
                disabled={!message.trim() || (ready.target.isDefault && !confirmed)}
                onClick={() => void confirm()}
              >
                <T>Confirm commit</T>
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
