import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import type {
  OrchestrationV2ProjectedTurnItem,
  ThreadWork,
  ThreadWorkReference,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AppWindowIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CodeIcon,
  EyeIcon,
  FileTextIcon,
  type LucideIcon,
  Maximize2Icon,
  Minimize2Icon,
  OctagonAlertIcon,
  PencilLineIcon,
  ReplyIcon,
} from "lucide-react";
import { use, useId, useRef, useState, type ReactNode } from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { CopyWorkReference } from "./CopyWorkReference";
import { announce } from "../../lib/announce";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { findRevealRef } from "./markdownFindContext";
import {
  type ArtifactDecision,
  artifactVersionTitle,
  composerFeedbackText,
  fencedCode,
  inlineCode,
  newestArtifactVersion,
  shownArtifactDecision,
} from "./ThreadWorkCard.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import "./threadWorkCard.css";

interface CardProps {
  readonly rowId: string;
  readonly projected: OrchestrationV2ProjectedTurnItem;
  readonly work: ThreadWork;
}

type Tone = "you" | "run" | "ok" | "bad";

const NO_THREAD = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("thread-work-card:no-thread"),
);

// The empty sandbox runs no script and refuses top navigation; this policy loads nothing from
// the network. Links aim at the top window, so a click cannot load a page inside the frame.
const HTML_PREVIEW_POLICY =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function htmlPreviewDocument(html: string): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const element of page.querySelectorAll("script, base, link, meta[http-equiv]")) {
    element.remove();
  }
  for (const element of page.querySelectorAll("[target], [formtarget]")) {
    element.removeAttribute("target");
    element.removeAttribute("formtarget");
  }
  const charset = page.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = HTML_PREVIEW_POLICY;
  const prefetch = page.createElement("meta");
  prefetch.httpEquiv = "x-dns-prefetch-control";
  prefetch.content = "off";
  const base = page.createElement("base");
  base.target = "_top";
  page.head.prepend(charset, policy, prefetch, base);
  return `<!doctype html>${page.documentElement.outerHTML}`;
}

/** Selects from the thread's loaded items. A guest page reads through its own routes instead. */
function useThreadItems<A>(
  select: (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) => A,
  none: A,
): A {
  const ctx = use(TimelineRowCtx);
  const threadRef = ctx.turnItemSource === undefined ? ctx.threadRef : null;
  const threadAtom: Atom.Atom<EnvironmentThreadStructure | null> =
    threadRef === null ? NO_THREAD : environmentThreadDetails.quietThreadAtom(threadRef);
  return useAtomValue(threadAtom, (thread) =>
    thread === null ? none : select(thread.projection.visibleTurnItems),
  );
}

/** A disclosure the reader set, kept across the virtualized row's remounts. */
function useRowToggle(rowId: string, name: string, initial: boolean) {
  const ctx = use(TimelineRowCtx);
  const remembered = ctx.workGroupViewState.expandedEntries;
  const key = `work-card:${rowId}:${name}`;
  const [chosen, setChosen] = useState<boolean | null>(() =>
    remembered.has(`${key}:on`) ? true : remembered.has(`${key}:off`) ? false : null,
  );
  const on = chosen ?? initial;
  const set = (next: boolean) => {
    if (next === on) return;
    ctx.onToggleWorkEntry(rowId);
    remembered.delete(`${key}:${next ? "off" : "on"}`);
    remembered.add(`${key}:${next ? "on" : "off"}`);
    setChosen(next);
  };
  return { on, set, toggle: () => set(!on) };
}

/** Puts a cited line into the composer below the draft and focuses it. Never sends. */
function useComposerFeedback() {
  const composer = useComposerHandleContext();
  const gt = useGT();
  const open = (reference: string, lead: string) => {
    const handle = composer?.current;
    const text =
      handle == null ? null : composerFeedbackText(handle.getSendContext().prompt, reference, lead);
    if (handle == null || (text !== null && !handle.insertTextAtEnd(text))) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    window.requestAnimationFrame(() => handle.focusAtEnd());
  };
  return { available: composer !== null, open };
}

export function ThreadWorkCard(props: CardProps) {
  switch (props.work.kind) {
    case "artifact":
      return <ArtifactCard {...props} />;
    case "review":
    case "review_request":
      return <ReviewCard {...props} />;
    default:
      return <StatusCard {...props} />;
  }
}

function ArtifactCard({ rowId, projected, work }: CardProps) {
  const m = useMessages();
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const titleId = useId();
  const bodyId = useId();
  const { item } = projected;
  const reference = {
    threadId: projected.sourceThreadId,
    artifactId: work.artifactId,
    version: work.version,
  };
  const referenceText = `${work.artifactId}@v${work.version}`;
  const name = gt`${{ title: work.title }} · Revision ${{ version: work.version }}`;
  const newest = useThreadItems(
    (rows) => newestArtifactVersion(rows, projected.sourceThreadId, work.artifactId),
    0,
  );
  const isNewest = work.version >= newest;
  const open = useRowToggle(rowId, "open", isNewest);
  const actionable =
    isNewest &&
    projected.visibility === "local" &&
    ctx.canOperateThread &&
    ctx.threadRef !== null &&
    ctx.turnItemSource === undefined;

  const feedback = useComposerFeedback();
  const decide = useOrchestrationCommand(threadEnvironment.decideArtifact, {
    reportFailure: false,
  });
  // Enter then a click can both land before a re-render; this guard is synchronous. Each click
  // is a new command: the server keeps refusals as receipts, and repeats a decision harmlessly.
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<ArtifactDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sent, setSent] = useState<{
    decision: ArtifactDecision;
    replaced: ArtifactDecision | undefined;
  } | null>(null);
  const decision = shownArtifactDecision(work.decision, sent);

  const feedbackLead = () =>
    gt`Changes for “${{ title: work.title.replace(/\s+/g, " ") }}” ${{ reference: inlineCode(referenceText) }}:`;

  const writeFeedback = () => {
    if (feedback.available) feedback.open(referenceText, feedbackLead());
    else
      setNote(gt`Describe the changes in a message, and copy the reference to cite this revision.`);
  };

  const submit = async (next: ArtifactDecision): Promise<boolean> => {
    if (!actionable || inFlight.current) return false;
    inFlight.current = true;
    setBusy(next);
    setError(null);
    setNote(null);
    let saved = false;
    try {
      const result = await decide({
        environmentId: ctx.activeThreadEnvironmentId,
        input: {
          threadId: item.threadId,
          turnItemId: item.id,
          decision: next,
          expectedDecision: decision,
        },
      });
      if (result._tag === "Success") {
        setSent({ decision: next, replaced: work.decision });
        announce(
          next === "accepted" ? gt`Accepted ${{ name }}` : gt`Changes requested for ${{ name }}`,
        );
        saved = true;
      } else if (!isAtomCommandInterrupted(result)) {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`Your decision was not saved. Try again.`,
        );
      }
    } catch (error) {
      setError(thrownErrorMessage(error, m) ?? gt`Your decision was not saved. Try again.`);
    }
    inFlight.current = false;
    setBusy(null);
    return saved;
  };

  const requestChanges = async () => {
    if (await submit("changes_requested")) writeFeedback();
  };

  const decisionBadge =
    decision === "accepted" ? (
      <Badge variant="ok">{gt`Accepted`}</Badge>
    ) : decision === "changes_requested" ? (
      <Badge variant="bad">{gt`Changes requested`}</Badge>
    ) : null;

  return (
    <article
      data-work="card"
      data-v2-item-type={item.type}
      data-work-kind={work.kind}
      aria-labelledby={titleId}
      aria-busy={busy !== null || undefined}
    >
      <WorkHeader
        icon={artifactIcon(work.format)}
        title={work.title}
        titleId={titleId}
        eyebrow={
          <>
            <span>
              {gt`Artifact · Revision ${{ version: work.version }} · ${{ format: formatLabel(work.format, gt) }}`}
            </span>
            {!actionable && decisionBadge}
            {!isNewest && (
              <Badge variant="chip">{gt`Newer: Revision ${{ version: newest }}`}</Badge>
            )}
          </>
        }
        tools={
          <>
            <CopyWorkReference reference={reference} name={name} />
            <Button
              variant="ghost-muted"
              size="xs"
              aria-expanded={open.on}
              aria-controls={open.on ? bodyId : undefined}
              data-scroll-anchor-ignore
              onClick={open.toggle}
            >
              {open.on ? gt`Hide` : gt`Show`}
              <ChevronDownIcon aria-hidden data-work="chevron" />
            </Button>
          </>
        }
      />
      {open.on ? (
        <div id={bodyId} data-work="body">
          <WorkBody rowId={rowId} work={work} name={name} />
        </div>
      ) : ctx.findActive && work.format !== "html" ? (
        <FindOnlyBody rowId={rowId} work={work} name={name} onReveal={() => open.set(true)} />
      ) : null}
      {actionable && (
        <footer data-work="actions">
          <p data-work="status" data-tone={toneOf(decision)}>
            {decision === "accepted" ? (
              <>
                <CircleCheckIcon size={15} aria-hidden />
                {gt`Accepted`}
              </>
            ) : decision === "changes_requested" ? (
              <>
                <CircleAlertIcon size={15} aria-hidden />
                {gt`Changes requested`}
              </>
            ) : null}
          </p>
          {decision === "changes_requested" ? (
            feedback.available && (
              <Button
                variant="outline"
                size="sm"
                aria-disabled={busy !== null || undefined}
                onClick={() => {
                  if (busy === null) writeFeedback();
                }}
              >
                <PencilLineIcon aria-hidden />
                {gt`Write feedback`}
              </Button>
            )
          ) : (
            <Button
              variant="outline"
              size="sm"
              aria-disabled={busy !== null || undefined}
              onClick={() => void requestChanges()}
            >
              {busy === "changes_requested" ? gt`Requesting…` : gt`Request changes`}
            </Button>
          )}
          {decision !== "accepted" && (
            <Button
              size="sm"
              aria-disabled={busy !== null || undefined}
              onClick={() => void submit("accepted")}
            >
              {busy === "accepted" ? gt`Accepting…` : gt`Accept this revision`}
            </Button>
          )}
          {error !== null && (
            <p data-work="error" role="alert">
              {error}
            </p>
          )}
          {note !== null && <p data-work="note">{note}</p>}
        </footer>
      )}
    </article>
  );
}

function ReviewCard({ rowId, projected, work }: CardProps) {
  const gt = useGT();
  const titleId = useId();
  const verdict = work.kind === "review" ? work.verdict : undefined;
  const { target } = work;
  const targetTitle = useThreadItems(
    (rows) => (target === undefined ? null : artifactVersionTitle(rows, target)),
    null,
  );
  const tone = verdict === "approved" ? "ok" : verdict === "changes_requested" ? "bad" : undefined;
  return (
    <article
      data-work="card"
      data-v2-item-type={projected.item.type}
      data-work-kind={work.kind}
      aria-labelledby={titleId}
    >
      <WorkHeader
        icon={
          verdict === "approved"
            ? CircleCheckIcon
            : verdict === "changes_requested"
              ? CircleAlertIcon
              : EyeIcon
        }
        tone={tone}
        title={work.title}
        titleId={titleId}
        eyebrow={
          <>
            <span>{work.kind === "review" ? gt`Review` : gt`Review requested`}</span>
            {verdict === "approved" && <Badge variant="ok">{gt`Approved`}</Badge>}
            {verdict === "changes_requested" && (
              <Badge variant="bad">{gt`Changes requested`}</Badge>
            )}
          </>
        }
      />
      <div data-work="body">
        <WorkBody rowId={rowId} work={work} name={work.title} />
        {target !== undefined && <WorkTarget target={target} title={targetTitle ?? work.title} />}
      </div>
    </article>
  );
}

function StatusCard({ rowId, projected, work }: CardProps) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const titleId = useId();
  const feedback = useComposerFeedback();
  const blocker = work.kind === "blocker";
  const reference = {
    threadId: projected.sourceThreadId,
    artifactId: work.artifactId,
    version: work.version,
  };
  const canReply =
    blocker &&
    feedback.available &&
    projected.visibility === "local" &&
    ctx.canOperateThread &&
    ctx.turnItemSource === undefined;
  return (
    <article
      data-work="card"
      data-v2-item-type={projected.item.type}
      data-work-kind={work.kind}
      aria-labelledby={titleId}
    >
      <WorkHeader
        icon={blocker ? OctagonAlertIcon : ActivityIcon}
        tone={blocker ? "you" : "run"}
        title={work.title}
        titleId={titleId}
        eyebrow={<span>{blocker ? gt`Blocked` : gt`Progress`}</span>}
        tools={blocker ? <CopyWorkReference reference={reference} name={work.title} /> : undefined}
      />
      {work.body.trim().length > 0 && (
        <div data-work="body">
          <WorkBody rowId={rowId} work={work} name={work.title} />
        </div>
      )}
      {canReply && (
        <footer data-work="actions">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const referenceText = `${reference.artifactId}@v${reference.version}`;
              feedback.open(
                referenceText,
                gt`About “${{ title: work.title }}” ${{ reference: inlineCode(referenceText) }}:`,
              );
            }}
          >
            <ReplyIcon aria-hidden />
            {gt`Reply in chat`}
          </Button>
        </footer>
      )}
    </article>
  );
}

function WorkHeader(props: {
  readonly icon: LucideIcon;
  readonly tone?: Tone | undefined;
  readonly eyebrow: ReactNode;
  readonly title: string;
  readonly titleId: string;
  readonly tools?: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <header data-work="head">
      <span data-work="glyph" data-tone={props.tone} aria-hidden>
        <Icon size={16} />
      </span>
      <div data-work="heading">
        <p data-work="eyebrow">{props.eyebrow}</p>
        <h3 data-work="title" id={props.titleId} data-thread-find-text="true">
          {props.title}
        </h3>
      </div>
      {props.tools !== undefined && <div data-work="tools">{props.tools}</div>}
    </header>
  );
}

const CLIP_LINES = 28;
const CLIP_CHARACTERS = 2_400;

function WorkBody(props: {
  readonly rowId: string;
  readonly work: ThreadWork;
  readonly name: string;
}) {
  const gt = useGT();
  const { work } = props;
  const source = useRowToggle(props.rowId, "source", false);
  const tall = useRowToggle(props.rowId, "tall", false);
  if (work.body.trim().length === 0) return null;
  if (work.format !== "html") return <ClippedText rowId={props.rowId} work={work} />;
  return (
    <>
      <div data-work="bar">
        <ToggleGroup
          aria-label={gt`View of ${{ name: props.name }}`}
          value={[source.on ? "source" : "preview"]}
          onValueChange={([next]) => {
            if (next === "source" || next === "preview") source.set(next === "source");
          }}
        >
          <ToggleGroupItem value="preview">{gt`Preview`}</ToggleGroupItem>
          <ToggleGroupItem value="source">
            {gt({ context: "view of an HTML page's code" })`Source`}
          </ToggleGroupItem>
        </ToggleGroup>
        {!source.on && (
          <Button
            variant="ghost-muted"
            size="xs"
            aria-pressed={tall.on}
            data-scroll-anchor-ignore
            onClick={tall.toggle}
          >
            {tall.on ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
            {tall.on ? gt`Shorter` : gt`Taller`}
          </Button>
        )}
      </div>
      {source.on ? (
        <ClippedText rowId={props.rowId} work={work} />
      ) : (
        <iframe
          data-work="frame"
          data-tall={tall.on ? "" : undefined}
          title={gt`Preview of ${{ name: props.name }}`}
          srcDoc={htmlPreviewDocument(work.body)}
          sandbox=""
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      )}
    </>
  );
}

/** Markdown, plain text, code or HTML source, clipped when long. */
function ClippedText(props: { readonly rowId: string; readonly work: ThreadWork }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { work } = props;
  const all = useRowToggle(props.rowId, "all", false);
  const lines = work.body.split("\n");
  const long = lines.length > CLIP_LINES || work.body.length > CLIP_CHARACTERS;
  const clipped = long && !all.on;
  // Find needs the whole text mounted to count matches inside the clip.
  const shown =
    clipped && !ctx.findActive
      ? lines.slice(0, CLIP_LINES).join("\n").slice(0, CLIP_CHARACTERS)
      : work.body;
  const revealRef = findRevealRef(() => all.set(true));
  return (
    <>
      <div
        ref={revealRef}
        data-work="sheet"
        data-clipped={clipped ? "" : undefined}
        data-thread-find-text="true"
        data-thread-find-fold={clipped ? "" : undefined}
      >
        {work.format === "text" ? (
          <pre data-work="text">{shown}</pre>
        ) : (
          <ChatMarkdown
            text={
              work.format === "markdown"
                ? shown
                : fencedCode(shown, work.format === "html" ? "html" : "")
            }
            cwd={ctx.markdownCwd}
            environmentId={ctx.activeThreadEnvironmentId}
            threadRef={ctx.threadRef ?? undefined}
            isStreaming={false}
            headingLevelOffset={3}
          />
        )}
      </div>
      {long && (
        <div data-work="more">
          <Button
            variant="outline"
            size="xs"
            aria-expanded={all.on}
            data-scroll-anchor-ignore
            onClick={all.toggle}
          >
            {all.on ? gt`Show less` : gt`Show all`}
          </Button>
        </div>
      )}
    </>
  );
}

/** A closed version's text, mounted hidden while find runs so a match can open it. */
function FindOnlyBody(props: {
  readonly rowId: string;
  readonly work: ThreadWork;
  readonly name: string;
  readonly onReveal: () => void;
}) {
  return (
    <div hidden ref={findRevealRef(props.onReveal)} data-thread-find-text="true">
      <WorkBody rowId={props.rowId} work={props.work} name={props.name} />
    </div>
  );
}

function WorkTarget(props: {
  readonly target: ThreadWorkReference;
  readonly title: string | null;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { target } = props;
  const name = gt`${{ title: props.title ?? target.artifactId }} · Revision ${{ version: target.version }}`;
  const elsewhere =
    ctx.turnItemSource === undefined &&
    ctx.threadRef !== null &&
    target.threadId !== ctx.threadRef.threadId;
  return (
    <div data-work="target">
      <span>
        {gt({ context: "a review is for this artifact revision" })`For`} <strong>{name}</strong>
      </span>
      <CopyWorkReference reference={target} name={name} />
      {elsewhere && (
        <Button
          variant="ghost-muted"
          size="xs"
          onClick={() => ctx.onOpenThread(target.threadId, ctx.activeThreadEnvironmentId)}
        >
          {gt`Open conversation`}
          <ArrowUpRightIcon aria-hidden />
        </Button>
      )}
    </div>
  );
}

function artifactIcon(format: ThreadWork["format"]): LucideIcon {
  switch (format) {
    case "html":
      return AppWindowIcon;
    case "code":
      return CodeIcon;
    default:
      return FileTextIcon;
  }
}

function formatLabel(format: ThreadWork["format"], gt: ReturnType<typeof useGT>): string {
  switch (format) {
    case "html":
      return "HTML";
    case "markdown":
      return "Markdown";
    case "code":
      return gt({ context: "an artifact's format" })`Code`;
    case "text":
      return gt({ context: "an artifact's format" })`Text`;
  }
}

function toneOf(decision: ArtifactDecision | undefined): Tone | undefined {
  return decision === "accepted" ? "ok" : decision === "changes_requested" ? "bad" : undefined;
}
