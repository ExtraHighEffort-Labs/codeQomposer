/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in HarborShelf.css. */
import { T, useGT, Var } from "gt-react";
import {
  Activity,
  AppWindowMac,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Check,
  CircleCheck,
  CircleDashed,
  Cloud,
  FolderGit2,
  Globe,
  History,
  Hourglass,
  House,
  Info,
  KeyRound,
  Laptop,
  ListChecks,
  Lock,
  Minus,
  Monitor,
  PencilLine,
  RefreshCw,
  RotateCw,
  Send,
  ShieldCheck,
  ShieldQuestion,
  SquareTerminal,
  Ticket,
  TriangleAlert,
  Unplug,
  Waypoints,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useRef } from "react";

import type { HarborProps, HarborRoute } from "./HarborTypes";
import { isSelfHostedMachineView } from "./MachineRoutes.logic";

const RING_RADIUS = 25;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const TICK_ANGLES = [0, 36, 72, 108, 144, 180, 216, 252, 288, 324] as const;
const SUNBURST_ANGLES = [8, 53, 98, 143, 188, 233, 278, 323] as const;
const MISSING_METRIC = "–";

function formatClockTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

function fileBaseName(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash < 0 ? normalized : normalized.slice(slash + 1);
}

function isClaudeAgent(agentName: string, thread: HarborProps["thread"]): boolean {
  return (
    /claude/i.test(agentName) ||
    /claude/i.test(thread.providerInstanceId) ||
    /claude/i.test(thread.modelSelection.model)
  );
}

function commandSummaryTone(status: string): "pass" | "fail" | "idle" {
  if (/(fail|error|exit\s+[1-9]|cancel|abort|timeout)/i.test(status)) return "fail";
  if (/(pass|ok|succeed|complete|done|exit\s+0)/i.test(status)) return "pass";
  return "idle";
}

interface OutputLine {
  readonly id: string;
  readonly text: string;
}

function commandOutputLines(output: string): readonly OutputLine[] {
  const raw = output.split(/\r?\n/);
  while (raw.length > 0 && raw[raw.length - 1]?.trim() === "") {
    raw.pop();
  }
  const seen = new Map<string, number>();
  return raw.map((text) => {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return { id: `${text}#${count}`, text };
  });
}

function firstMeaningfulLine(output: string): string {
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

function outputLineKind(line: string): "ok" | "err" | "plain" {
  const trimmed = line.trim();
  if (/^(?:✓|✔|PASS\b)/i.test(trimmed)) return "ok";
  if (/^(?:×|✗|✖|FAIL\b|Error\b)/i.test(trimmed)) return "err";
  return "plain";
}

function stripLeadingMarker(line: string): string {
  return line.trim().replace(/^[✓✔×✗✖]\s*/, "");
}

function AgentMark({
  agentName,
  thread,
  size = 16,
}: {
  readonly agentName: string;
  readonly thread: HarborProps["thread"];
  readonly size?: number;
}) {
  if (isClaudeAgent(agentName, thread)) {
    return (
      <svg
        className="hs-agent-mark"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        {SUNBURST_ANGLES.map((angle, index) => (
          <path
            key={angle}
            className="hs-agent-ray"
            d={index % 2 === 1 ? "M12 12L12 4.2" : "M12 12L12 2.2"}
            strokeWidth="2.3"
            strokeLinecap="round"
            transform={`rotate(${angle} 12 12)`}
          />
        ))}
        <circle className="hs-agent-core" cx="12" cy="12" r="2.2" />
      </svg>
    );
  }
  return <Bot size={size} className="hs-agent-fallback" aria-hidden="true" />;
}

function RouteProtocolIcon({ route }: { readonly route: HarborRoute }) {
  const key = `${route.id} ${route.name}`;
  if (/tailscale/i.test(key)) return <Waypoints size={15} aria-hidden="true" />;
  if (/(lan|local|wifi)/i.test(key)) return <Wifi size={15} aria-hidden="true" />;
  if (/ssh/i.test(key)) return <SquareTerminal size={15} aria-hidden="true" />;
  if (/vpn/i.test(key)) return <ShieldCheck size={15} aria-hidden="true" />;
  if (/(relay|cloud)/i.test(key)) return <Cloud size={15} aria-hidden="true" />;
  if (/loopback/i.test(key)) return <Laptop size={15} aria-hidden="true" />;
  return <Globe size={15} aria-hidden="true" />;
}

function RouteToneCell({ route }: { readonly route: HarborRoute }) {
  switch (route.tone) {
    case "ok":
      return (
        <span className="hs-sea">
          <CircleCheck size={13} aria-hidden="true" />
          <span className="hs-cell-text">{route.status}</span>
        </span>
      );
    case "pending":
      return (
        <span className="hs-sea">
          <CircleDashed size={13} aria-hidden="true" />
          <span className="hs-cell-text">{route.status}</span>
        </span>
      );
    case "failed":
      return (
        <span className="hs-terr">
          <TriangleAlert size={13} aria-hidden="true" />
          <span className="hs-cell-text">{route.status}</span>
        </span>
      );
    case "idle":
      return (
        <span className="hs-quiet">
          <KeyRound size={13} aria-hidden="true" />
          <span className="hs-cell-text">{route.status}</span>
        </span>
      );
  }
}

function CountdownRing({
  retrySeconds,
  busy,
}: {
  readonly retrySeconds: number | null;
  readonly busy: boolean;
}) {
  const clamped = retrySeconds === null ? null : Math.max(0, retrySeconds);
  const total =
    clamped === null ? 10 : clamped <= 10 ? 10 : clamped <= 30 ? 30 : Math.max(60, clamped);
  const fraction = clamped === null ? (busy ? 0.35 : 0) : Math.min(1, clamped / total);
  const dashOn = RING_CIRCUMFERENCE * fraction;

  return (
    <svg className="hs-ring" width="62" height="62" viewBox="0 0 62 62" aria-hidden="true">
      <circle
        className="hs-ring-track"
        cx="31"
        cy="31"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="3"
      />
      <circle
        className="hs-ring-arc"
        cx="31"
        cy="31"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={`${dashOn.toFixed(1)} ${RING_CIRCUMFERENCE.toFixed(1)}`}
        transform="rotate(-90 31 31)"
      />
      {TICK_ANGLES.map((angle) => (
        <path
          key={angle}
          className="hs-ring-tick"
          d="M31 2.5v2.6"
          strokeWidth="1"
          transform={`rotate(${angle} 31 31)`}
        />
      ))}
    </svg>
  );
}

function resolveAgentName(props: HarborProps, gt: ReturnType<typeof useGT>): string {
  return props.evidence.agent.trim() || props.thread.providerInstanceId || gt`Agent`;
}

function awaySummaryText(props: HarborProps, gt: ReturnType<typeof useGT>): string {
  const { evidence, machine } = props;
  if (!evidence.loaded) {
    return gt`Loading recent activity from ${{ host: machine.label }}.`;
  }
  const messageCount = evidence.messages.length;
  const hasCommand =
    evidence.command?.finished &&
    evidence.command.atMs !== null &&
    evidence.command.atMs >= props.sinceMs;
  const hasApproval = evidence.approval !== null;
  const sinceTime = formatClockTime(props.sinceMs);

  if (messageCount === 0 && !hasCommand && !hasApproval) {
    return sinceTime
      ? gt`No new replies, command output, or approval requests since ${{ time: sinceTime }}.`
      : gt`No new replies, command output, or approval requests yet.`;
  }

  if (messageCount > 0 && hasCommand && hasApproval) {
    return messageCount === 1
      ? gt`1 new reply and a finished command on ${{ host: machine.label }}. One request is waiting for you.`
      : gt`${{ count: messageCount }} new replies and a finished command on ${{ host: machine.label }}. One request is waiting for you.`;
  }
  if (messageCount > 0 && hasCommand) {
    return messageCount === 1
      ? gt`1 new reply and a finished command on ${{ host: machine.label }}.`
      : gt`${{ count: messageCount }} new replies and a finished command on ${{ host: machine.label }}.`;
  }
  if (messageCount > 0 && hasApproval) {
    return messageCount === 1
      ? gt`1 new reply on ${{ host: machine.label }}. One request is waiting for you.`
      : gt`${{ count: messageCount }} new replies on ${{ host: machine.label }}. One request is waiting for you.`;
  }
  if (messageCount > 0) {
    return messageCount === 1
      ? gt`1 new reply on ${{ host: machine.label }}.`
      : gt`${{ count: messageCount }} new replies on ${{ host: machine.label }}.`;
  }
  if (hasCommand && hasApproval) {
    return gt`A command finished on ${{ host: machine.label }}. One request is waiting for you.`;
  }
  if (hasCommand) {
    return gt`A command finished on ${{ host: machine.label }}.`;
  }
  return gt`One request is waiting for you on ${{ host: machine.label }}.`;
}

export function OfflineShelf(props: HarborProps) {
  const gt = useGT();
  const draftId = useId();
  const noteId = useId();
  const agentName = resolveAgentName(props, gt);
  const sinceTime = formatClockTime(props.lostAtMs);
  const lastSeenTime = formatClockTime(props.lastSeenMs);
  const activeFile = props.file ?? props.evidence.lastFile;
  const receiptText = props.receipt !== null && props.receipt.trim() !== "" ? props.receipt : null;
  const retrySeconds =
    props.connection.retrySeconds === null
      ? null
      : Math.max(0, Math.ceil(props.connection.retrySeconds));

  const retryHeadline = props.connection.busy
    ? gt`Checking connection…`
    : retrySeconds !== null
      ? retrySeconds === 1
        ? gt`Next retry in 1 second`
        : gt`Next retry in ${{ count: retrySeconds }} seconds`
      : props.connection.canRetry
        ? gt`Automatic retry paused`
        : gt`Waiting to reconnect`;

  const draftStatusLabel = !props.canEdit
    ? gt`Read-only`
    : props.draft.trim().length > 0
      ? gt`Unsent`
      : gt`Empty`;

  return (
    <>
      <div className="hs-zone">
        <div className="hs-lab">
          <Unplug size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            <T>
              <Var>{props.viewer}</Var> · this device
            </T>
          </span>
          <span className="hs-labr">
            {props.machine.connected ? (
              <span className="hs-tag hs-ok">
                <Wifi size={12} aria-hidden="true" />
                <T>Online</T>
              </span>
            ) : (
              <span className="hs-tag hs-terr">
                <WifiOff size={12} aria-hidden="true" />
                <T>Offline</T>
              </span>
            )}
          </span>
        </div>
        <h2 className="hs-h">
          <T>Last saved view</T>
        </h2>
        <p className="hs-p">
          {sinceTime ? (
            props.canEdit ? (
              <T>
                <Var>{props.viewer}</Var> lost contact at <Var>{sinceTime}</Var>. You can still read
                the last saved view and edit your draft.
              </T>
            ) : (
              <T>
                <Var>{props.viewer}</Var> lost contact at <Var>{sinceTime}</Var>. You can still read
                the last saved view here.
              </T>
            )
          ) : props.canEdit ? (
            <T>
              <Var>{props.viewer}</Var> lost contact with <Var>{props.machine.label}</Var>. You can
              still read the last saved view and edit your draft.
            </T>
          ) : (
            <T>
              <Var>{props.viewer}</Var> lost contact with <Var>{props.machine.label}</Var>. You can
              still read the last saved view here.
            </T>
          )}
        </p>
        <div className="hs-sub">
          {lastSeenTime ? (
            <T>
              Last confirmed · <Var>{lastSeenTime}</Var>
            </T>
          ) : (
            <T>No confirmed contact time yet</T>
          )}
        </div>
        <div className="hs-rows">
          <div className="hs-row">
            <AgentMark agentName={agentName} thread={props.thread} size={15} />
            <span>
              {activeFile ? (
                activeFile.line !== null ? (
                  <T>
                    <Var>{agentName}</Var> was last on{" "}
                    <b className="hs-mono">
                      <Var>{fileBaseName(activeFile.path)}</Var>
                    </b>{" "}
                    at line <Var>{activeFile.line}</Var>
                  </T>
                ) : (
                  <T>
                    <Var>{agentName}</Var> was last on{" "}
                    <b className="hs-mono">
                      <Var>{fileBaseName(activeFile.path)}</Var>
                    </b>
                  </T>
                )
              ) : props.evidence.activity ? (
                <T>
                  <Var>{agentName}</Var> · <Var>{props.evidence.activity}</Var>
                </T>
              ) : (
                <T>No saved file activity yet</T>
              )}
            </span>
            {activeFile || props.evidence.activity ? (
              <span className="hs-tag hs-muted">
                <History size={12} aria-hidden="true" />
                {lastSeenTime ? (
                  <T>
                    As of <Var>{lastSeenTime}</Var>
                  </T>
                ) : (
                  <T>Saved view</T>
                )}
              </span>
            ) : null}
          </div>
          <div className="hs-row">
            <SquareTerminal size={15} aria-hidden="true" />
            <span>
              {receiptText !== null ? (
                <Var>{receiptText}</Var>
              ) : props.evidence.command ? (
                <T>
                  <b className="hs-mono">
                    <Var>{props.evidence.command.title}</Var>
                  </b>{" "}
                  · <Var>{props.evidence.command.status}</Var>
                </T>
              ) : (
                <T>No unconfirmed command recorded</T>
              )}
            </span>
            {receiptText !== null ? (
              <span className="hs-tag hs-ok">
                <CircleCheck size={12} aria-hidden="true" />
                <T>Confirmed</T>
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <PencilLine size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            <T>
              Draft · kept on <Var>{props.viewer}</Var>
            </T>
          </span>
          <span className="hs-labr">
            <span className="hs-quiet">{draftStatusLabel}</span>
          </span>
        </div>
        <div className={props.canEdit ? "hs-editor" : "hs-editor hs-editor-readonly"}>
          <label htmlFor={draftId} className="hs-sr-only">
            <T>Draft message</T>
          </label>
          <textarea
            id={draftId}
            className="hs-textarea"
            value={props.draft}
            readOnly={!props.canEdit}
            aria-readonly={!props.canEdit || undefined}
            aria-describedby={noteId}
            placeholder={
              props.canEdit
                ? gt`Write a draft to keep on this device…`
                : gt`Draft editing is read-only here.`
            }
            onChange={(event) => {
              if (props.canEdit) props.onDraft(event.target.value);
            }}
          />
          <div className="hs-efoot">
            <span className="hs-chip">
              <AgentMark agentName={agentName} thread={props.thread} size={13} />
              <span className="hs-chip-text">
                <T>
                  To <Var>{agentName}</Var>
                </T>
              </span>
            </span>
            <span className="hs-chip hs-host">
              <Monitor size={13} aria-hidden="true" />
              <span className="hs-chip-text">{props.machine.label}</span>
            </span>
            <span className="hs-grow" />
            <button type="button" className="hs-btn hs-off" disabled aria-describedby={noteId}>
              <Lock size={15} aria-hidden="true" />
              <T>Send paused</T>
            </button>
          </div>
        </div>
        <p id={noteId} className="hs-note">
          <Lock size={13} aria-hidden="true" />
          <span>
            {!props.canEdit ? (
              <T>You have read-only access here. Draft editing and sending are paused.</T>
            ) : (
              <T>
                Send and Stop are paused until <Var>{props.machine.label}</Var> reconnects.
              </T>
            )}
          </span>
        </p>
      </div>

      <div className="hs-zone hs-end">
        <div className="hs-lab">
          <RotateCw size={14} aria-hidden="true" />
          <span>
            <T>Reconnecting</T>
          </span>
          <span className="hs-labr">
            <span className="hs-quiet">
              {props.connection.busy
                ? gt`Trying…`
                : retrySeconds !== null
                  ? gt`Automatic`
                  : gt`Manual`}
            </span>
          </span>
        </div>
        <div className="hs-count">
          <CountdownRing retrySeconds={retrySeconds} busy={props.connection.busy} />
          <b className="hs-secs" aria-hidden="true">
            {retrySeconds !== null ? (
              <>
                {retrySeconds}
                <small>s</small>
              </>
            ) : props.connection.busy ? (
              <RotateCw size={19} aria-hidden="true" />
            ) : (
              MISSING_METRIC
            )}
          </b>
          <div>
            <div className="hs-big">{retryHeadline}</div>
            <div className="hs-quiet">
              {props.connection.attempt !== null && props.connection.maxAttempts !== null ? (
                <T>
                  Attempt <Var>{props.connection.attempt}</Var> of{" "}
                  <Var>{props.connection.maxAttempts}</Var> to <Var>{props.machine.label}</Var>
                </T>
              ) : props.connection.attempt !== null ? (
                <T>
                  Attempt <Var>{props.connection.attempt}</Var> to <Var>{props.machine.label}</Var>
                </T>
              ) : (
                <T>
                  To <Var>{props.machine.label}</Var>
                </T>
              )}
            </div>
          </div>
        </div>
        <div className="hs-actions">
          <button
            type="button"
            className="hs-btn hs-pri hs-wide"
            disabled={!props.connection.canRetry || props.connection.busy}
            onClick={props.connection.retry}
          >
            <RotateCw size={15} aria-hidden="true" />
            {props.connection.busy ? gt`Retrying…` : gt`Retry now`}
          </button>
          <button
            type="button"
            className="hs-btn hs-ghost"
            onClick={() => props.onScreen("routes")}
          >
            <Waypoints size={15} aria-hidden="true" />
            <T>Routes</T>
          </button>
        </div>
        {props.connection.error ? (
          <p className="hs-note hs-note-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{props.connection.error}</span>
          </p>
        ) : (
          <p className="hs-note">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>
              {receiptText !== null ? (
                <T>The pending request will not be sent again.</T>
              ) : (
                <T>No messages or commands are resent automatically.</T>
              )}
            </span>
          </p>
        )}
      </div>
    </>
  );
}

export function RoutesShelf(props: HarborProps) {
  const gt = useGT();
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const { connection, machine, viewer } = props;
  const primary = isSelfHostedMachineView(machine);
  const routes = connection.routes;
  const selected = connection.selected;
  const statusTime = formatClockTime(props.lastSeenMs) || formatClockTime(props.sinceMs);
  const receiptText = props.receipt !== null && props.receipt.trim() !== "" ? props.receipt : null;
  const attempt = connection.attempt;
  const visibleAttempts = Math.min(connection.maxAttempts ?? attempt ?? 0, 5);
  const firstAttempt = Math.max(1, (attempt ?? 0) - visibleAttempts + 1);
  const selectedIndex =
    selected === null ? -1 : routes.findIndex((route) => route.id === selected.id);
  const focusableIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const idleRoute =
    selected && selected.tone === "idle"
      ? selected
      : (routes.find((route) => route.tone === "idle") ?? null);

  const handleRouteKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (routes.length === 0) return;
    let nextIndex = -1;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (index + 1) % routes.length;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (index - 1 + routes.length) % routes.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = routes.length - 1;
    }
    if (nextIndex < 0) return;
    const targetRoute = routes[nextIndex];
    if (!targetRoute) return;
    event.preventDefault();
    connection.select(targetRoute.id);
    rowRefs.current.get(targetRoute.id)?.focus();
  };

  return (
    <>
      <div className="hs-zone">
        <div className="hs-lab">
          <RotateCw size={14} aria-hidden="true" />
          <span>
            <T>Reconnecting</T>
          </span>
          <span className="hs-labr">
            {statusTime ? <span className="hs-quiet">{statusTime}</span> : null}
          </span>
        </div>
        <h2 className="hs-h">
          <T>Automatic retries</T>
        </h2>
        <p className="hs-p">
          {connection.maxAttempts !== null ? (
            <T>
              After <Var>{connection.maxAttempts}</Var> attempts, <Var>{viewer}</Var> will wait for
              you to choose a route.
            </T>
          ) : primary ? (
            <T>
              This window reconnects to <Var>{machine.label}</Var> using its current address.
            </T>
          ) : (
            <T>
              Choose a verified route or check routes manually from <Var>{viewer}</Var>.
            </T>
          )}
        </p>
        {visibleAttempts > 0 ? (
          <div className="hs-steps" data-steps={visibleAttempts}>
            {Array.from({ length: visibleAttempts }, (_, index) => {
              const stepNum = index + firstAttempt;
              const isPast = attempt !== null && stepNum < attempt;
              const isCurrent = attempt !== null && stepNum === attempt;
              const stepClass = isPast
                ? "hs-step hs-done-bad"
                : isCurrent
                  ? connection.busy
                    ? "hs-step hs-now"
                    : "hs-step hs-done-bad"
                  : "hs-step";
              const stepStatus = isPast
                ? gt`Tried`
                : isCurrent
                  ? connection.busy
                    ? gt`Trying now`
                    : gt`Tried`
                  : gt`Waiting`;
              return (
                <div key={stepNum} className={stepClass}>
                  <i aria-hidden="true" />
                  <b>{gt`Attempt ${{ number: stepNum }}`}</b>
                  <span>{stepStatus}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="hs-empty-inline">
            <T>Automatic retry count is not reported for this connection.</T>
          </div>
        )}
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <Waypoints size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            <T>
              Routes to <Var>{machine.label}</Var>
            </T>
          </span>
          {!primary && (
            <span className="hs-labr">
              <button
                type="button"
                className="hs-lab-btn"
                disabled={connection.busy}
                onClick={connection.probe}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {connection.busy ? gt`Checking…` : gt`Check routes`}
              </button>
            </span>
          )}
        </div>
        {routes.length === 0 ? (
          <div className="hs-empty-box">
            <p className="hs-p">
              <T>
                No routes are configured for <Var>{machine.label}</Var> yet.
              </T>
            </p>
            <div className="hs-actions">
              <button
                type="button"
                className="hs-btn hs-sec"
                disabled={connection.busy}
                onClick={connection.probe}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {connection.busy ? gt`Checking…` : gt`Check routes`}
              </button>
              <button
                type="button"
                className="hs-btn hs-ghost"
                onClick={() => props.onAddRoute(machine)}
              >
                <SquareTerminal size={14} aria-hidden="true" />
                <T>Add route</T>
              </button>
            </div>
          </div>
        ) : (
          <div className="hs-table-wrap">
            <div
              className="hs-table"
              role="radiogroup"
              aria-label={gt`Routes to ${{ host: machine.label }}`}
            >
              <div className="hs-tr hs-th" aria-hidden="true">
                <span>
                  <T>Route</T>
                </span>
                <span>
                  <T>Status</T>
                </span>
                <span>
                  <T>Note</T>
                </span>
                <span>
                  <T>Latency</T>
                </span>
              </div>
              <div className="hs-table-body">
                {routes.map((route, index) => {
                  const isSelected = selected?.id === route.id;
                  const latency =
                    route.latencyMs !== null && Number.isFinite(route.latencyMs)
                      ? gt`${{ ms: Math.round(route.latencyMs) }} ms`
                      : MISSING_METRIC;
                  return (
                    <button
                      key={route.id}
                      ref={(node) => {
                        if (node) rowRefs.current.set(route.id, node);
                        else rowRefs.current.delete(route.id);
                      }}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      tabIndex={index === focusableIndex ? 0 : -1}
                      className={isSelected ? "hs-tr hs-tr-btn hs-sel" : "hs-tr hs-tr-btn"}
                      onClick={() => connection.select(route.id)}
                      onKeyDown={(event) => handleRouteKeyDown(event, index)}
                    >
                      <span>
                        <RouteProtocolIcon route={route} />
                        <span className="hs-cell-text">{route.name}</span>
                      </span>
                      <RouteToneCell route={route} />
                      <span>
                        <span className="hs-cell-text">{route.note}</span>
                      </span>
                      <span className="hs-mono">{latency}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="hs-zone hs-end">
        <div className="hs-lab">
          <ListChecks size={14} aria-hidden="true" />
          <span>
            <T>After reconnecting</T>
          </span>
        </div>
        <ol className="hs-list">
          <li>
            <em>1</em>
            <span>
              {selected ? (
                <T>
                  Verify <Var>{machine.label}</Var> on <Var>{selected.name}</Var>
                </T>
              ) : (
                <T>
                  Choose or add a route to <Var>{machine.label}</Var>
                </T>
              )}
            </span>
          </li>
          <li>
            <em>2</em>
            <span>
              {receiptText !== null ? (
                <T>
                  Confirm receipt: <Var>{receiptText}</Var>
                </T>
              ) : (
                <T>Check whether any pending request arrived</T>
              )}
            </span>
          </li>
          <li>
            <em>3</em>
            <span>
              <T>Restore the session and show the result</T>
            </span>
          </li>
        </ol>
        {connection.error ? (
          <p className="hs-note hs-note-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{connection.error}</span>
          </p>
        ) : (
          <p className="hs-note">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>
              <T>
                Nothing is resent automatically. Your draft stays on <Var>{viewer}</Var>.
              </T>
            </span>
          </p>
        )}
        <div className="hs-actions">
          <button
            type="button"
            className="hs-btn hs-ghost"
            onClick={() => (primary ? props.onScreen("offline") : props.onAddRoute(machine))}
          >
            {!primary && <SquareTerminal size={15} aria-hidden="true" />}
            {primary
              ? gt`Back`
              : idleRoute
                ? gt`Set up ${{ route: idleRoute.name }}`
                : gt`Add route`}
          </button>
          <span className="hs-grow" />
          <button
            type="button"
            className="hs-btn hs-pri"
            disabled={connection.busy || (primary ? !connection.canRetry : !selected?.usable)}
            onClick={primary ? connection.retry : connection.useRoute}
          >
            <Waypoints size={15} aria-hidden="true" />
            {primary
              ? gt`Retry now`
              : selected
                ? gt`Use ${{ route: selected.name }}`
                : gt`Choose a route`}
          </button>
        </div>
      </div>
    </>
  );
}

export function SwitchShelf(props: HarborProps) {
  const gt = useGT();
  const includeDraftId = useId();
  const agentName = resolveAgentName(props, gt);
  const lastSeenTime = formatClockTime(props.evidence.command?.atMs ?? null);
  const receiptText = props.receipt !== null && props.receipt.trim() !== "" ? props.receipt : null;
  const routeBadgeText =
    props.machine.route && props.connection.activeLatencyMs !== null
      ? gt`${{ route: props.machine.route }} · ${{ ms: Math.round(props.connection.activeLatencyMs) }} ms`
      : props.machine.route || gt`Connected`;
  const draftHasContent = props.draft.trim().length > 0;
  const includeDisabled = !props.canIncludeDraft || props.transferring;
  const includeChecked = props.includeDraft && props.canIncludeDraft;

  return (
    <>
      <div className="hs-zone">
        <div className="hs-lab">
          <Wifi size={14} aria-hidden="true" />
          <span>{props.machine.connected ? gt`Back online` : gt`Offline`}</span>
          <span className="hs-labr">
            {props.machine.connected ? (
              <span className="hs-chip hs-ok">
                <Waypoints size={13} aria-hidden="true" />
                <span className="hs-chip-text">{routeBadgeText}</span>
              </span>
            ) : (
              <span className="hs-tag hs-terr">
                <WifiOff size={12} aria-hidden="true" />
                <T>Offline</T>
              </span>
            )}
          </span>
        </div>
        <h2 className="hs-h">
          <T>Ready to switch</T>
        </h2>
        <div className="hs-route">
          <span className="hs-chip">
            <AppWindowMac size={13} aria-hidden="true" />
            <span className="hs-chip-text">{props.viewer}</span>
          </span>
          <span className="hs-arrow" aria-hidden="true">
            <ArrowRight size={15} />
          </span>
          <button
            type="button"
            className="hs-chip hs-chip-btn"
            disabled={props.transferring}
            onClick={props.onChooseViewer}
          >
            <Laptop size={13} aria-hidden="true" />
            <span className="hs-chip-text">
              {props.destination ? props.destination.label : gt`Choose device`}
            </span>
          </button>
          {props.destination ? (
            <span className="hs-quiet">
              <T>Paired</T>
            </span>
          ) : null}
        </div>
        {receiptText !== null ? (
          <div className="hs-receipt">
            <CircleCheck size={17} aria-hidden="true" />
            <div>
              <b>{receiptText}</b>
              <span>
                {lastSeenTime ? (
                  <T>
                    Confirmed at <Var>{lastSeenTime}</Var>
                  </T>
                ) : (
                  <T>
                    Confirmed on <Var>{props.machine.label}</Var>
                  </T>
                )}
              </span>
            </div>
          </div>
        ) : (
          <div className="hs-receipt hs-receipt-idle">
            <Info size={17} aria-hidden="true" />
            <div>
              <b>
                <T>No recent command receipt</T>
              </b>
              <span>
                <T>Only workspace state is transferred.</T>
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <Ticket size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            {props.destination
              ? gt`Goes to ${{ device: props.destination.label }}`
              : gt`Goes to selected device`}
          </span>
          <span className="hs-labr">
            <span className="hs-quiet">
              <T>Workspace state only</T>
            </span>
          </span>
        </div>
        <div className="hs-checks">
          <div className="hs-ck">
            <Check size={14} aria-hidden="true" />
            <span>
              {props.hasTimeline ? (
                <T>
                  <b>
                    <Var>{props.thread.title}</Var>
                  </b>{" "}
                  conversation and scroll position
                </T>
              ) : (
                <T>
                  <b>
                    <Var>{props.thread.title}</Var>
                  </b>{" "}
                  conversation
                </T>
              )}
            </span>
          </div>
          {props.file ? (
            <div className="hs-ck">
              <Check size={14} aria-hidden="true" />
              <span>
                {props.file.line !== null ? (
                  <T>
                    <b className="hs-mono">
                      <Var>{fileBaseName(props.file.path)}</Var>
                    </b>{" "}
                    open at line <Var>{props.file.line}</Var>
                  </T>
                ) : (
                  <T>
                    <b className="hs-mono">
                      <Var>{fileBaseName(props.file.path)}</Var>
                    </b>{" "}
                    open in files
                  </T>
                )}
              </span>
            </div>
          ) : (
            <div className="hs-ck hs-ck-muted">
              <Minus size={14} aria-hidden="true" />
              <span>
                <T>No file selected to transfer</T>
              </span>
            </div>
          )}
          {props.previewName ? (
            <div className="hs-ck">
              <Check size={14} aria-hidden="true" />
              <span>
                {props.savedPreviewOnly ? (
                  <T>
                    Saved preview of{" "}
                    <b className="hs-mono">
                      <Var>{props.previewName}</Var>
                    </b>
                  </T>
                ) : (
                  <T>
                    Preview:{" "}
                    <b className="hs-mono">
                      <Var>{props.previewName}</Var>
                    </b>
                  </T>
                )}
              </span>
            </div>
          ) : (
            <div className="hs-ck hs-ck-muted">
              <Minus size={14} aria-hidden="true" />
              <span>
                <T>No preview tab selected</T>
              </span>
            </div>
          )}
          <label
            htmlFor={includeDraftId}
            className={includeDisabled ? "hs-ck hs-box hs-box-disabled" : "hs-ck hs-box"}
          >
            <span className="hs-cb-wrap">
              <input
                id={includeDraftId}
                type="checkbox"
                className="hs-cb-input"
                checked={includeChecked}
                disabled={includeDisabled}
                onChange={(event) => props.onIncludeDraft(event.target.checked)}
              />
              {includeChecked ? (
                <span className="hs-cb-mark" aria-hidden="true">
                  <Check size={11} strokeWidth={2.8} />
                </span>
              ) : null}
            </span>
            <span>
              <b>
                <T>Include draft</T>
              </b>
              {draftHasContent ? <q>{props.draft}</q> : null}
              <small>
                {!draftHasContent ? (
                  <T>No unsent draft to include</T>
                ) : !props.canIncludeDraft ? (
                  <T>Draft cannot be included in this transfer</T>
                ) : props.destination ? (
                  <T>
                    Opens as an unsent draft on <Var>{props.destination.label}</Var>
                  </T>
                ) : (
                  <T>Opens as an unsent draft on the selected device</T>
                )}
              </small>
            </span>
          </label>
        </div>
      </div>

      <div className="hs-zone hs-end">
        <div className="hs-lab">
          <House size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            <T>
              Stays on <Var>{props.machine.label}</Var>
            </T>
          </span>
        </div>
        <div className="hs-rows hs-tight">
          <div className="hs-row">
            <FolderGit2 size={15} aria-hidden="true" />
            <span>
              {props.thread.branch ? (
                <T>
                  Files for <Var>{props.project.title}</Var> on{" "}
                  <b className="hs-mono">
                    <Var>{props.thread.branch}</Var>
                  </b>
                </T>
              ) : (
                <T>
                  Files for <Var>{props.project.title}</Var>
                </T>
              )}
            </span>
          </div>
          <div className="hs-row">
            <Activity size={15} aria-hidden="true" />
            <span>
              {props.previewName && !props.savedPreviewOnly ? (
                <T>
                  Preview session for <Var>{props.previewName}</Var>
                </T>
              ) : (
                <T>Running servers and terminal sessions</T>
              )}
            </span>
          </div>
          <div className="hs-row">
            <AgentMark agentName={agentName} thread={props.thread} size={15} />
            <span>
              <T>
                <Var>{agentName}</Var> and its tools
              </T>
            </span>
          </div>
        </div>
        {props.transferError ? (
          <p className="hs-note hs-note-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{props.transferError}</span>
          </p>
        ) : !props.destination ? (
          <p className="hs-note">
            <Info size={13} aria-hidden="true" />
            <span>
              <T>Choose a paired device before sending workspace state.</T>
            </span>
          </p>
        ) : (
          <p className="hs-note">
            <Info size={13} aria-hidden="true" />
            <span>
              <T>
                Files and running work stay on <Var>{props.machine.label}</Var>.
              </T>
            </span>
          </p>
        )}
        <div className="hs-actions">
          <button
            type="button"
            className="hs-btn hs-ghost"
            disabled={props.transferring}
            onClick={props.onCancel}
          >
            <T>Cancel</T>
          </button>
          <span className="hs-grow" />
          {props.destination ? (
            <button
              type="button"
              className="hs-btn hs-pri"
              disabled={!props.canTransfer || props.transferring}
              onClick={props.onTransfer}
            >
              <Send size={15} aria-hidden="true" />
              {props.transferring
                ? gt`Sending…`
                : gt`Send to ${{ device: props.destination.label }}`}
            </button>
          ) : (
            <button
              type="button"
              className="hs-btn hs-pri"
              disabled={props.transferring}
              onClick={props.onChooseViewer}
            >
              <Laptop size={15} aria-hidden="true" />
              <T>Choose device</T>
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function HostShelf(props: HarborProps) {
  const gt = useGT();
  const draftId = useId();
  const noteId = useId();
  const lastCompositionEndAtRef = useRef<number | null>(null);
  const agentName = resolveAgentName(props, gt);
  const sinceTime = formatClockTime(props.sinceMs);
  const command = props.evidence.command;
  const cmdTime = formatClockTime(command?.atMs ?? null);
  const cmdLine = command ? firstMeaningfulLine(command.output) : "";
  const cmdTone = command ? commandSummaryTone(command.status) : "idle";
  const agentStatus = props.evidence.approval
    ? gt`Waiting for approval`
    : props.evidence.activity || gt`Idle`;
  const routeBadge =
    props.connection.activeLatencyMs !== null
      ? gt`${{ host: props.machine.label }} · ${{ ms: Math.round(props.connection.activeLatencyMs) }} ms`
      : props.machine.label;
  const draftTag = !props.canEdit
    ? gt`Read-only`
    : props.draft.trim().length > 0
      ? gt`Unsent`
      : gt`Empty`;
  const canSendNow =
    props.reviewInChat ||
    (props.canEdit && props.draft.trim().length > 0 && props.machine.connected);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSendNow) return;
    props.onSend();
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    if (event.nativeEvent.isComposing) return;
    if (
      lastCompositionEndAtRef.current !== null &&
      Math.abs(event.timeStamp - lastCompositionEndAtRef.current) < 50
    ) {
      return;
    }
    if (!canSendNow) return;
    event.currentTarget.form?.requestSubmit();
  };

  return (
    <>
      <div className="hs-zone">
        <div className="hs-lab">
          <Laptop size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            <T>
              <Var>{props.viewer}</Var> · here
            </T>
          </span>
          <span className="hs-labr">
            {props.machine.connected ? (
              <span className="hs-chip hs-ok">
                <Waypoints size={13} aria-hidden="true" />
                <span className="hs-chip-text">{routeBadge}</span>
              </span>
            ) : (
              <span className="hs-tag hs-terr">
                <WifiOff size={12} aria-hidden="true" />
                <T>Offline</T>
              </span>
            )}
          </span>
        </div>
        <h2 className="hs-h">
          <T>While you were away</T>
        </h2>
        {props.evidence.error ? (
          <p className="hs-p hs-note-error" role="alert">
            {props.evidence.error}
          </p>
        ) : (
          <p className="hs-p">{awaySummaryText(props, gt)}</p>
        )}
        <div className="hs-actions">
          <button type="button" className="hs-btn hs-pri" onClick={() => props.onScreen("catchup")}>
            <History size={15} aria-hidden="true" />
            <T>Catch up</T>
          </button>
          {sinceTime ? (
            <span className="hs-quiet">
              <T>
                Since <Var>{sinceTime}</Var>
              </T>
            </span>
          ) : null}
        </div>
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <SquareTerminal size={14} aria-hidden="true" />
          <span>
            <T>Agent and terminal</T>
          </span>
          <span className="hs-labr">
            <span className="hs-chip hs-host">
              <Monitor size={13} aria-hidden="true" />
              <span className="hs-chip-text">
                <T>
                  Runs on <Var>{props.machine.label}</Var>
                </T>
              </span>
            </span>
          </span>
        </div>
        <div className="hs-agent">
          <AgentMark agentName={agentName} thread={props.thread} size={17} />
          <b>{agentName}</b>
          <span className="hs-quiet">{agentStatus}</span>
        </div>
        <div className="hs-term">
          <div className="hs-tt">
            <span>{props.project.title}</span>
            {props.thread.branch ? <span>{props.thread.branch}</span> : null}
            <span className="hs-grow" />
            <span>{props.machine.label}</span>
          </div>
          {command ? (
            <>
              <div>
                <em>$</em>
                <span className="hs-term-cmd">{command.title}</span>
              </div>
              {cmdLine ? (
                <div
                  className={
                    cmdTone === "pass" ? "hs-pass" : cmdTone === "fail" ? "hs-fail" : "hs-dim"
                  }
                >
                  {cmdTone === "pass" ? (
                    <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                  ) : cmdTone === "fail" ? (
                    <X size={12} strokeWidth={2.4} aria-hidden="true" />
                  ) : null}
                  <span className="hs-term-cmd">{stripLeadingMarker(cmdLine)}</span>
                </div>
              ) : null}
              <div className="hs-dim">
                {cmdTime && command.finished
                  ? gt`Finished ${{ time: cmdTime }} · ${{ status: command.status }}`
                  : command.status}
              </div>
            </>
          ) : (
            <div className="hs-dim">
              <T>No recent command output yet.</T>
            </div>
          )}
        </div>
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <PencilLine size={14} aria-hidden="true" />
          <span>
            <T>Draft</T>
          </span>
          <span className="hs-labr">
            <span className="hs-tag hs-muted">
              <CircleDashed size={12} aria-hidden="true" />
              {draftTag}
            </span>
          </span>
        </div>
        <form className="hs-editor-form" onSubmit={handleSubmit}>
          <div className={props.canEdit ? "hs-editor" : "hs-editor hs-editor-readonly"}>
            <label htmlFor={draftId} className="hs-sr-only">
              <T>Draft message</T>
            </label>
            <textarea
              id={draftId}
              className="hs-textarea"
              value={props.draft}
              readOnly={!props.canEdit}
              aria-readonly={!props.canEdit || undefined}
              aria-describedby={noteId}
              placeholder={
                props.canEdit
                  ? gt`Message ${{ agent: agentName }}…`
                  : gt`Draft editing is read-only here.`
              }
              onChange={(event) => {
                if (props.canEdit) props.onDraft(event.target.value);
              }}
              onCompositionEnd={(event) => {
                lastCompositionEndAtRef.current = event.timeStamp;
              }}
              onKeyDown={handleTextareaKeyDown}
            />
            <div className="hs-efoot">
              <span className="hs-chip">
                <AgentMark agentName={agentName} thread={props.thread} size={13} />
                <span className="hs-chip-text">{agentName}</span>
              </span>
              <span className="hs-chip hs-host">
                <Monitor size={13} aria-hidden="true" />
                <span className="hs-chip-text">{props.machine.label}</span>
              </span>
              <span className="hs-grow" />
              {props.reviewInChat ? (
                <button type="submit" className="hs-btn hs-sec">
                  <ArrowUpRight size={14} aria-hidden="true" />
                  <T>Review in chat</T>
                </button>
              ) : (
                <button type="submit" className="hs-btn hs-sec" disabled={!canSendNow}>
                  <ArrowUp size={14} aria-hidden="true" />
                  <T>Send</T>
                </button>
              )}
            </div>
          </div>
        </form>
        <p id={noteId} className="hs-note">
          <Monitor size={13} aria-hidden="true" />
          <span>
            {!props.machine.connected ? (
              <T>
                <Var>{props.machine.label}</Var> is offline. Reconnect to send.
              </T>
            ) : props.reviewInChat ? (
              <T>Open chat to review attachments, approvals, or pending input before sending.</T>
            ) : !props.canEdit ? (
              <T>
                You have read-only access on <Var>{props.machine.label}</Var>.
              </T>
            ) : (
              <T>
                Your message goes to <Var>{agentName}</Var> on <Var>{props.machine.label}</Var>.
              </T>
            )}
          </span>
        </p>
      </div>
    </>
  );
}

export function CatchupShelf(props: HarborProps) {
  const gt = useGT();
  const agentName = resolveAgentName(props, gt);
  const sinceTime = formatClockTime(props.sinceMs);
  const messageCount = props.evidence.messages.length;
  const messageCountLabel =
    messageCount === 1 ? gt`1 message` : gt`${{ count: messageCount }} messages`;
  const command = props.evidence.command;
  const cmdLines = command ? commandOutputLines(command.output) : [];
  const cmdTime = formatClockTime(command?.atMs ?? null);
  const cmdTone = command ? commandSummaryTone(command.status) : "idle";
  const approval = props.evidence.approval;
  const approvalTime = formatClockTime(approval?.atMs ?? null);
  const draftPreview = props.draft.trim();
  const draftStripTag = !props.canEdit
    ? gt`Draft · read-only`
    : draftPreview.length > 0
      ? gt`Draft · unsent`
      : gt`Open draft`;

  return (
    <>
      <div className="hs-zone">
        <div className="hs-lab">
          <History size={14} aria-hidden="true" />
          <span className="hs-lab-title">
            {sinceTime ? (
              <T>
                Catch up · since <Var>{sinceTime}</Var>
              </T>
            ) : (
              <T>Catch up</T>
            )}
          </span>
          <span className="hs-labr">
            <span className="hs-quiet">{messageCountLabel}</span>
          </span>
        </div>
        <div className="hs-msgs">
          {messageCount > 0 ? (
            props.evidence.messages.map((entry) => {
              const msgTime = formatClockTime(entry.atMs);
              return (
                <div key={entry.id} className="hs-msg">
                  <AgentMark agentName={agentName} thread={props.thread} size={16} />
                  <div>
                    <div className="hs-who">
                      <b>{agentName}</b>
                      {msgTime ? <span>{msgTime}</span> : null}
                    </div>
                    <p>{entry.text}</p>
                  </div>
                </div>
              );
            })
          ) : !props.evidence.loaded ? (
            <p className="hs-empty-inline">
              <T>
                Loading messages from <Var>{props.machine.label}</Var>…
              </T>
            </p>
          ) : props.evidence.error ? (
            <p className="hs-empty-inline hs-note-error" role="alert">
              {props.evidence.error}
            </p>
          ) : (
            <p className="hs-empty-inline">
              {sinceTime ? (
                <T>
                  No new messages since <Var>{sinceTime}</Var>.
                </T>
              ) : (
                <T>No new messages yet.</T>
              )}
            </p>
          )}
        </div>
        <button type="button" className="hs-strip" onClick={() => props.onScreen("host")}>
          <PencilLine size={13} aria-hidden="true" />
          <span className="hs-strip-text">
            {draftPreview.length > 0 ? props.draft : gt`No draft yet`}
          </span>
          <span className="hs-grow" />
          <span className="hs-tag hs-muted">
            <CircleDashed size={12} aria-hidden="true" />
            {draftStripTag}
          </span>
        </button>
      </div>

      <div className="hs-zone">
        <div className="hs-lab">
          <SquareTerminal size={14} aria-hidden="true" />
          <span className="hs-lab-title">{command ? command.title : gt`Command output`}</span>
          <span className="hs-labr">
            <span className="hs-chip hs-host">
              <Monitor size={13} aria-hidden="true" />
              <span className="hs-chip-text">{props.machine.label}</span>
            </span>
          </span>
        </div>
        <div className="hs-term hs-long">
          {command ? (
            <>
              {cmdLines.map((entry) => {
                const kind = outputLineKind(entry.text);
                if (kind === "ok") {
                  return (
                    <div key={entry.id} className="hs-ok-line">
                      <Check size={11} strokeWidth={2.4} aria-hidden="true" />
                      <span>{stripLeadingMarker(entry.text)}</span>
                    </div>
                  );
                }
                if (kind === "err") {
                  return (
                    <div key={entry.id} className="hs-err-line">
                      <X size={11} strokeWidth={2.4} aria-hidden="true" />
                      <span>{stripLeadingMarker(entry.text)}</span>
                    </div>
                  );
                }
                return (
                  <div key={entry.id} className="hs-out-line">
                    <span>{entry.text}</span>
                  </div>
                );
              })}
              <div
                className={
                  cmdTone === "pass"
                    ? "hs-pass hs-summary-line"
                    : cmdTone === "fail"
                      ? "hs-fail hs-summary-line"
                      : "hs-dim hs-summary-line"
                }
              >
                <span>{command.status}</span>
                <span className="hs-grow" />
                {cmdTime ? <span>{cmdTime}</span> : null}
              </div>
            </>
          ) : (
            <div className="hs-dim">
              <T>No command output recorded for this session yet.</T>
            </div>
          )}
        </div>
      </div>

      {approval ? (
        <div className="hs-zone hs-end hs-ask">
          <div className="hs-lab">
            <ShieldQuestion size={14} aria-hidden="true" />
            <span>
              <T>Needs your approval</T>
            </span>
            <span className="hs-labr">
              <span className="hs-tag hs-terr">
                <Hourglass size={12} aria-hidden="true" />
                <T>Pending</T>
              </span>
            </span>
          </div>
          <h2 className="hs-h">{approval.title}</h2>
          <div className="hs-cmd">
            <span className="hs-mono">{approval.detail || approval.title}</span>
            <span className="hs-chip hs-host">
              <Monitor size={13} aria-hidden="true" />
              <span className="hs-chip-text">
                <T>
                  on <Var>{props.machine.label}</Var>
                </T>
              </span>
            </span>
          </div>
          <p className="hs-p">
            {!approval.canDecide ? (
              <T>Open the conversation to review the full request and available decisions.</T>
            ) : approvalTime ? (
              <T>
                <Var>{agentName}</Var> asked at <Var>{approvalTime}</Var>. If approved, it runs once
                and reports back here.
              </T>
            ) : (
              <T>
                <Var>{agentName}</Var> is waiting for your approval. If approved, it runs once and
                reports back here.
              </T>
            )}
          </p>
          {props.evidence.error ? (
            <p className="hs-note hs-note-error" role="alert">
              <TriangleAlert size={13} aria-hidden="true" />
              <span>{props.evidence.error}</span>
            </p>
          ) : null}
          {approval.canDecide || props.evidence.deciding ? (
            <div className="hs-actions">
              <button
                type="button"
                className="hs-btn hs-ghost"
                disabled={!approval.canDecide || props.evidence.deciding}
                onClick={() => props.evidence.decide(approval.id, false)}
              >
                <X size={15} aria-hidden="true" />
                <T>Decline</T>
              </button>
              <span className="hs-grow" />
              <button
                type="button"
                className="hs-btn hs-pri"
                disabled={!approval.canDecide || props.evidence.deciding}
                onClick={() => props.evidence.decide(approval.id, true)}
              >
                <Check size={15} aria-hidden="true" />
                {props.evidence.deciding ? gt`Submitting…` : gt`Approve once`}
              </button>
            </div>
          ) : (
            <div className="hs-actions">
              <button
                type="button"
                className="hs-btn hs-ghost"
                onClick={() => props.onScreen("host")}
              >
                <T>Back to workspace</T>
              </button>
              <span className="hs-grow" />
              <button type="button" className="hs-btn hs-pri" onClick={() => props.onChat()}>
                <T>Review in chat</T>
              </button>
            </div>
          )}
        </div>
      ) : !props.evidence.loaded || props.thread.hasPendingApprovals ? (
        <div className="hs-zone hs-end">
          <div className="hs-lab">
            <ShieldQuestion size={14} aria-hidden="true" />
            <span>
              <T>Approvals</T>
            </span>
          </div>
          <h2 className="hs-h">
            {props.thread.hasPendingApprovals ? gt`Review in chat` : gt`Checking approvals…`}
          </h2>
          <p className="hs-p">
            {props.evidence.error ??
              gt`Check the conversation for the latest requests from ${{ agent: agentName }}.`}
          </p>
          <div className="hs-actions">
            <button type="button" className="hs-btn hs-pri" onClick={() => props.onChat()}>
              <T>Open conversation</T>
            </button>
          </div>
        </div>
      ) : (
        <div className="hs-zone hs-end">
          <div className="hs-lab">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              <T>Approvals</T>
            </span>
            <span className="hs-labr">
              <span className="hs-tag hs-muted">
                <Check size={12} aria-hidden="true" />
                <T>Clear</T>
              </span>
            </span>
          </div>
          <h2 className="hs-h">
            <T>No pending approvals</T>
          </h2>
          <p className="hs-p">
            <T>
              <Var>{agentName}</Var> is not waiting on any permission requests right now.
            </T>
          </p>
          <div className="hs-actions">
            <button
              type="button"
              className="hs-btn hs-ghost"
              onClick={() => props.onScreen("host")}
            >
              <T>Back to workspace</T>
            </button>
            <span className="hs-grow" />
            <button
              type="button"
              className="hs-btn hs-pri"
              onClick={() => props.onScreen("switch")}
            >
              <Send size={15} aria-hidden="true" />
              <T>Switch device</T>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
