import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2ThreadProjection, ScopedThreadRef } from "@t3tools/contracts";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import {
  BotIcon,
  FileCode2Icon,
  GaugeIcon,
  LayersIcon,
  MessageSquareIcon,
  OctagonPauseIcon,
  PencilLineIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { usePreviewVersionImage, usePreviewVersions } from "../preview/usePreviewVersions";
import { ProviderMark } from "../runs/RunArt";
import { useUsageConsole, type ConsoleView } from "./consoleView";
import "./ConsoleArt.css";

const SLIP_W = 336;
const SLIP_H = 233;
const STUB_P = 112;
const NOTCH_R = 6;
const CORNER_CUT = 16;

const SLIP_SHAPE = `M3 0H${STUB_P - NOTCH_R}A${NOTCH_R} ${NOTCH_R} 0 0 0 ${STUB_P + NOTCH_R} 0H${SLIP_W - CORNER_CUT}L${SLIP_W} ${CORNER_CUT}V${SLIP_H - 3}Q${SLIP_W} ${SLIP_H} ${SLIP_W - 3} ${SLIP_H}H${STUB_P + NOTCH_R}A${NOTCH_R} ${NOTCH_R} 0 0 0 ${STUB_P - NOTCH_R} ${SLIP_H}H3Q0 ${SLIP_H} 0 ${SLIP_H - 3}V3Q0 0 3 0Z`;

const PERFORATION_Y: readonly number[] = Array.from(
  { length: 21 },
  (_, index) => +(16 + index * 10.05).toFixed(1),
);

const SECRET_SNIPPET_PATTERN =
  /(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization|bearer)\s*[:=]\s*\S+|\bbearer\s+[a-z0-9._~+/=-]{12,}|\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9]{10,}|akia[0-9a-z]{16}|xox[baprs]-[a-z0-9-]{10,}|eyj[a-z0-9_-]{10,}\.[a-z0-9_-]{10,})|https?:\/\/[^\s/]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu;

const EMAIL_PATTERN = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;

const ABS_PATH_PATTERN =
  /(?:[a-zA-Z]:\\|\\\\)[^\s"'`,;)]+|\/(?:Users|home|root|etc|var|opt|tmp|mnt|Volumes)\/[^\s"'`,;)]+/gu;

const SECRET_FILENAME_PATTERN =
  /^(?:\.env(?:\..+)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|credentials(?:\..+)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|authorized_keys|known_hosts)$/i;

type StampTone = "teal" | "apri" | "peri";

function pathBasename(value: string): string {
  const parts = value.split(/[/\\]+/).filter(Boolean);
  return parts.at(-1) ?? "";
}

function safeFileBasename(value: string | null | undefined): string | null {
  if (!value) return null;
  const base = pathBasename(value.trim());
  if (!base || SECRET_FILENAME_PATTERN.test(base)) return null;
  return base;
}

function safeProjectLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[a-zA-Z]:\\|\\\\|^\/(?:Users|home|root|etc|var|opt|tmp|mnt|Volumes)\//i.test(trimmed)) {
    const base = pathBasename(trimmed);
    return base || null;
  }
  return trimmed;
}

function safeSlipSnippet(raw: string | null | undefined, maxLength: number): string | null {
  if (!raw) return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  if (SECRET_SNIPPET_PATTERN.test(collapsed) || EMAIL_PATTERN.test(collapsed)) return null;
  const sanitized = collapsed.replace(ABS_PATH_PATTERN, (match) => {
    const base = safeFileBasename(match);
    return base ?? "";
  });
  const cleaned = sanitized.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1).trimEnd()}…` : cleaned;
}

function deriveLatestUserQuestion(
  projection: OrchestrationV2ThreadProjection | null,
): string | null {
  if (!projection) return null;
  for (let index = projection.messages.length - 1; index >= 0; index -= 1) {
    const message = projection.messages[index]!;
    if (message.role !== "user" || message.workflowScript || message.idleCompaction) continue;
    const text = message.text.trim();
    if (!text || text.toLowerCase() === "/compact") continue;
    const safe = safeSlipSnippet(text, 74);
    if (safe) return safe;
  }
  return null;
}

function deriveLastEditedFile(view: ConsoleView): string | null {
  const fromStopped = safeFileBasename(view.stopped?.current?.lastFile);
  if (fromStopped) return fromStopped;
  const projection = view.projection;
  if (!projection) return null;
  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index]!;
    if (item.type !== "file_change" || item.toolNonExecutionKind) continue;
    if (item.status === "failed" || item.status === "cancelled" || item.status === "interrupted") {
      continue;
    }
    const candidate =
      item.changes && item.changes.length > 0 ? item.changes.at(-1)!.path : item.fileName;
    const safe = safeFileBasename(candidate);
    if (safe) return safe;
  }
  return safeFileBasename(projection.checkpoints.at(-1)?.files.at(-1)?.path);
}

function deriveContextUsage(view: ConsoleView) {
  const projection = view.projection;
  if (!projection) return null;
  const activeProviderThreadId = projection.thread.activeProviderThreadId;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === activeProviderThreadId,
  );
  const candidateTurns = activeProviderThreadId
    ? projection.providerTurns.filter((turn) => turn.providerThreadId === activeProviderThreadId)
    : projection.providerTurns;
  const liveUsage = latestProviderTurnTokenUsage(candidateTurns, projection, providerThread);
  return deriveLatestContextWindowSnapshot(projection.visibleTurnItems, liveUsage, providerThread);
}

function HarborEmblem() {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx={8} cy={8} r={6.5} stroke="currentColor" strokeWidth={1.2} />
      <circle cx={8} cy={8.6} r={2.4} data-uc-slip-emblem-sun="" />
      <path d="M2.6 10.6H13.4" stroke="currentColor" strokeWidth={1.1} />
    </svg>
  );
}

function SlipPreviewArt({
  threadRef,
  versionId,
}: {
  threadRef: ScopedThreadRef;
  versionId: string;
}) {
  const image = usePreviewVersionImage(threadRef, versionId);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const activeSrc = image.src !== null && brokenSrc !== image.src ? image.src : null;

  if (!activeSrc) {
    return <span data-uc-slip-harbor="dusk" aria-hidden="true" />;
  }
  return (
    <img
      data-uc-slip-img=""
      src={activeSrc}
      alt=""
      draggable={false}
      onError={() => setBrokenSrc(activeSrc)}
    />
  );
}

export function ProjectSlip() {
  const gt = useGT();
  const view = useUsageConsole();
  const { versions } = usePreviewVersions(view.threadRef);
  const latestVersion = versions[0] ?? null;

  const projectLabel = safeProjectLabel(view.project);
  const branchLabel = view.branch?.trim() || null;
  const hasChat = view.threadRef !== null;
  const titleText = view.title?.trim() || (hasChat ? gt`Untitled chat` : gt`No chat open`);
  const questionSnippet = deriveLatestUserQuestion(view.projection);
  const draftSnippet = safeSlipSnippet(view.draft, 64);
  const lastFile = deriveLastEditedFile(view);
  const isRunning =
    view.shell?.latestRun?.status === "running" ||
    view.projection?.runs.at(-1)?.status === "running";

  const statusStamp = ((): { tone: StampTone; icon: ReactNode; label: string } => {
    if (view.tab === "fallback") {
      return {
        tone: "apri",
        icon: <OctagonPauseIcon size={12} strokeWidth={2} aria-hidden="true" />,
        label: view.stopped?.limited
          ? gt`Stopped · limit`
          : view.stopped
            ? gt`Paused`
            : gt`No stopped run`,
      };
    }
    if (view.tab === "limits") {
      const account = view.selected ?? view.active;
      if (account?.usedPercent !== null && account?.usedPercent !== undefined) {
        const pct = Math.round(account.usedPercent);
        return {
          tone: pct >= 80 ? "apri" : "peri",
          icon: <GaugeIcon size={12} strokeWidth={2} aria-hidden="true" />,
          label: account.primary?.label
            ? gt`${{ pct }}% used · ${{ window: account.primary.label }}`
            : gt`${{ pct }}% used`,
        };
      }
      return {
        tone: "teal",
        icon: <GaugeIcon size={12} strokeWidth={2} aria-hidden="true" />,
        label: gt`Usage not reported`,
      };
    }
    if (view.tab === "context") {
      const contextWindow = deriveContextUsage(view);
      if (contextWindow) {
        const used = formatContextWindowTokens(contextWindow.usedTokens);
        const max =
          contextWindow.maxTokens != null && contextWindow.maxTokens > 0
            ? formatContextWindowTokens(contextWindow.maxTokens)
            : null;
        return {
          tone: "peri",
          icon: <LayersIcon size={12} strokeWidth={2} aria-hidden="true" />,
          label: max ? gt`${{ used }} of ${{ max }}` : gt`${{ used }} tokens`,
        };
      }
      return {
        tone: "peri",
        icon: <LayersIcon size={12} strokeWidth={2} aria-hidden="true" />,
        label: hasChat ? gt`No context data` : gt`No chat open`,
      };
    }
    if (view.tab === "models") {
      if (view.selection) {
        const entry = view.entries.find(
          (candidate) => candidate.instanceId === view.selection?.instanceId,
        );
        const modelMeta = entry?.models.find(
          (candidate) => candidate.slug === view.selection?.model,
        );
        const modelLabel = modelMeta
          ? getDisplayModelName(modelMeta, { preferShortName: true })
          : view.selection.model;
        const reasoningDescriptor =
          modelMeta?.capabilities?.optionDescriptors?.find(isReasoningSelect) ?? null;
        const effortLabel = reasoningDescriptor
          ? getProviderOptionCurrentLabel(reasoningDescriptor, view.selection)
          : undefined;
        return {
          tone: "teal",
          icon: entry ? (
            <ProviderMark entry={entry} size={12} />
          ) : (
            <BotIcon size={12} aria-hidden="true" />
          ),
          label: effortLabel ? `${modelLabel} · ${effortLabel}` : modelLabel,
        };
      }
      return {
        tone: "teal",
        icon: <BotIcon size={12} aria-hidden="true" />,
        label: gt`No model selected`,
      };
    }
    if (view.active) {
      return {
        tone: "teal",
        icon: <ProviderMark entry={view.active.entry} size={12} />,
        label: gt`${{ name: view.active.entry.displayName }} · in use`,
      };
    }
    if (view.selected) {
      return {
        tone: "teal",
        icon: <ProviderMark entry={view.selected.entry} size={12} />,
        label: view.selected.entry.displayName,
      };
    }
    return {
      tone: "teal",
      icon: <MessageSquareIcon size={12} strokeWidth={2} aria-hidden="true" />,
      label: hasChat ? gt`No active account` : gt`No chat open`,
    };
  })();

  const activeUsed = view.active?.usedPercent;
  const badgeLead = view.stopped?.limited
    ? gt`Paused`
    : activeUsed !== null && activeUsed !== undefined
      ? `${Math.round(activeUsed)}%`
      : latestVersion
        ? gt`v${{ version: latestVersion.version }}`
        : view.machine;

  const stubSubtitle = latestVersion
    ? gt`Saved preview`
    : (view.active?.entry.displayName ?? (hasChat ? view.machine : gt`Usage console`));

  return (
    <section data-uc-slip-wrap="" aria-label={gt`Selected chat`}>
      <article data-uc-slip="">
        <svg
          data-uc-slip-sheet=""
          viewBox={`0 0 ${SLIP_W} ${SLIP_H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <path data-uc-slip-paper="" d={SLIP_SHAPE} />
          <path
            data-uc-slip-fold=""
            d={`M${SLIP_W - CORNER_CUT} 0L${SLIP_W - CORNER_CUT} ${CORNER_CUT}L${SLIP_W} ${CORNER_CUT}Z`}
          />
          <path
            data-uc-slip-edge=""
            d={`M${STUB_P + 9} 7.5H${SLIP_W - CORNER_CUT - 6.5}L${SLIP_W - 7.5} ${CORNER_CUT + 6.5}V${SLIP_H - 7.5}H${STUB_P + 9}`}
          />
          <g data-uc-slip-holes="">
            {PERFORATION_Y.map((cy) => (
              <circle key={cy} cx={STUB_P} cy={cy} r={1.25} />
            ))}
          </g>
        </svg>

        <div data-uc-slip-stub="" aria-hidden="true">
          <div data-uc-slip-site="">
            <span data-uc-slip-bar="">
              <HarborEmblem />
              <b>{projectLabel ?? gt`Workspace`}</b>
            </span>
            <span data-uc-slip-art="">
              {view.threadRef !== null && latestVersion !== null ? (
                <SlipPreviewArt threadRef={view.threadRef} versionId={latestVersion.id} />
              ) : (
                <span data-uc-slip-harbor={hasChat ? "dusk" : "gold"} aria-hidden="true" />
              )}
            </span>
            <span data-uc-slip-meta="">
              <b>{projectLabel ?? (hasChat ? titleText : gt`Chat`)}</b>
              <span>{stubSubtitle}</span>
            </span>
            <span data-uc-slip-badge="" data-held={view.stopped?.limited ? "true" : undefined}>
              <b>{badgeLead}</b>
              <em>{gt`Chat`}</em>
            </span>
          </div>
        </div>

        <div data-uc-slip-body="">
          <div data-uc-slip-where="">
            {projectLabel ? <span>{projectLabel}</span> : null}
            {projectLabel && branchLabel ? <i>/</i> : null}
            {branchLabel ? (
              <span data-uc-slip-mono="">{branchLabel}</span>
            ) : !projectLabel ? (
              <span>{view.machine}</span>
            ) : null}
          </div>

          <h3 data-uc-slip-title="">
            <button
              type="button"
              data-uc-slip-open=""
              onClick={view.onClose}
              aria-label={gt`${{ title: titleText }}: Return to chat`}
            >
              {titleText}
            </button>
          </h3>

          {questionSnippet ? <p data-uc-slip-ask="">{`“${questionSnippet}”`}</p> : null}

          {view.stopped ? (
            <p data-uc-slip-file="">
              <FileCode2Icon size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {lastFile ? (
                  view.stopped.current?.checkpointAt ? (
                    <>
                      {gt`Stopped at`} <b data-uc-slip-mono="">{lastFile}</b>
                      {" · "}
                      {gt`changes kept`}
                    </>
                  ) : (
                    <>
                      {gt`Stopped at`} <b data-uc-slip-mono="">{lastFile}</b>
                    </>
                  )
                ) : view.stopped.current?.checkpointAt ? (
                  gt`Paused · changes kept`
                ) : (
                  gt`Paused`
                )}
              </span>
            </p>
          ) : lastFile ? (
            <p data-uc-slip-file="">
              <FileCode2Icon size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {isRunning ? gt`Working in` : gt`Last edited`}{" "}
                <b data-uc-slip-mono="">{lastFile}</b>
              </span>
            </p>
          ) : null}

          {draftSnippet ? (
            <div data-uc-slip-draft="">
              <span data-uc-slip-dk="">
                <PencilLineIcon size={11} strokeWidth={2} aria-hidden="true" />
                {gt`Draft, unsent`}
              </span>
              <p>{draftSnippet}</p>
            </div>
          ) : null}

          <div data-uc-slip-foot="">
            <span data-uc-slip-stamp={statusStamp.tone}>
              {statusStamp.icon}
              <span>{statusStamp.label}</span>
            </span>
            <svg
              data-uc-slip-cancel={statusStamp.tone}
              width={58}
              height={22}
              viewBox="0 0 58 22"
              preserveAspectRatio="xMinYMid slice"
              aria-hidden="true"
              focusable="false"
            >
              {[4, 11, 18].map((y) => (
                <path key={y} d={`M1 ${y}q3.5-3 7 0t7 0 7 0 7 0 7 0 7 0 7 0 7 0`} />
              ))}
            </svg>
          </div>
        </div>
      </article>
    </section>
  );
}
