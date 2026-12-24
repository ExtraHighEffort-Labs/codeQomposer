/* oxlint-disable shadcn/no-unknown-classes -- Approved ToolGuide.css supplies ax-* and ap-* classes. */
import { useGT } from "gt-react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  Copy,
  CornerDownRight,
  Info,
  LoaderCircle,
  MessageSquareText,
  Send,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useToolGuide, type GuideActivity } from "./guide";
import {
  buildCopyRequestText,
  canCreateActivityHandoff,
  countGuideActivities,
  filterGuideActivities,
  formatActivityBytes,
  formatActivityClock,
  formatActivityDuration,
  formatActivityShortClock,
  parseRequestEntries,
  type GuideActivityFilter,
} from "./guideActivity.logic";
import { GuideToolIcon } from "./GuideArt";
import "./GuideActivity.css";

const RULER_TICKS = Array.from({ length: 31 }, (_, index) => index);
const MAX_QUIET_TOOLS = 4;

function WaveRule() {
  return (
    <svg className="ax-wave" width={84} height={8} viewBox="0 0 84 8" aria-hidden="true">
      <path
        d="M0 3q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0q3-2.4 6 0t6 0"
        fill="none"
        strokeWidth={0.7}
        strokeOpacity={0.7}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 6.2q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0q3-2 6 0t6 0"
        fill="none"
        strokeWidth={0.5}
        strokeOpacity={0.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function OkMark({ size = 12 }: { readonly size?: number }) {
  return (
    <svg className="ax-ok" width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
      <circle cx={7} cy={7} r={6.3} />
      <path
        d="M4.2 7.2l1.9 1.9 3.8-4"
        fill="none"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PermissionStamp({ tone }: { readonly tone: "allow" | "deny" | "ask" | "neutral" }) {
  const stroke =
    tone === "deny"
      ? "#b3512a"
      : tone === "ask"
        ? "#795918"
        : tone === "neutral"
          ? "#69634f"
          : "#0d615c";
  return (
    <svg className="ap-stamp" width={66} height={66} viewBox="0 0 66 66" aria-hidden="true">
      <circle cx={33} cy={33} r={30} fill="none" stroke={stroke} strokeWidth={1.4} />
      <circle
        cx={33}
        cy={33}
        r={25}
        fill="none"
        stroke={stroke}
        strokeWidth={0.6}
        strokeDasharray="2 2"
      />
      {tone === "deny" ? (
        <path
          d="M24 24l18 18M42 24L24 42"
          fill="none"
          stroke={stroke}
          strokeWidth={2.6}
          strokeLinecap="round"
        />
      ) : tone === "ask" ? (
        <path
          d="M33 21v14M33 43v2"
          fill="none"
          stroke={stroke}
          strokeWidth={2.8}
          strokeLinecap="round"
        />
      ) : tone === "neutral" ? (
        <path d="M24 33h18" fill="none" stroke={stroke} strokeWidth={2.4} strokeLinecap="round" />
      ) : (
        <path
          d="M22 34l7 7 15-16"
          fill="none"
          stroke={stroke}
          strokeWidth={2.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

const TEAR_PATH = `M0 0H400V1${Array.from({ length: 40 }, (_, k) => `L${k * 10 + 5} 8L${k * 10 + 10} 1`).join("")}V0Z`;

function nodeClassFor(entry: GuideActivity): string {
  if (entry.kind === "message") return "ax-n-msg";
  if (entry.kind === "setting") return "ax-n-set";
  if (entry.status === "working") return "ax-n-run";
  if (entry.status === "succeeded") return "ax-n-call";
  return "ax-n-tool";
}

function permissionToneFor(entry: GuideActivity): "allow" | "deny" | "ask" | "neutral" {
  if (!entry.permission) return "neutral";
  const lower = entry.permission.toLowerCase();
  if (
    lower.includes("denied") ||
    lower.includes("declined") ||
    lower.includes("cancelled") ||
    lower.includes("expired") ||
    lower === "off"
  ) {
    return "deny";
  }
  if (lower.includes("ask") || lower.includes("waiting") || lower.includes("pending")) {
    return "ask";
  }
  return "allow";
}

function kindBadgeLabel(entry: GuideActivity, gt: ReturnType<typeof useGT>): string {
  if (entry.kind === "message") return gt`Message`;
  if (entry.kind === "tool") return gt`Tool call`;
  if (entry.permission) return gt`Permission`;
  return gt`Setting`;
}

function statusLabel(status: GuideActivity["status"], gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "working":
      return gt`Working`;
    case "succeeded":
      return gt`Succeeded`;
    case "failed":
      return gt`Failed`;
    case "info":
      return gt`Recorded`;
  }
}

function statusIcon(status: GuideActivity["status"]) {
  switch (status) {
    case "working":
      return <LoaderCircle size={14} aria-hidden="true" />;
    case "succeeded":
      return <CircleCheck size={14} aria-hidden="true" />;
    case "failed":
      return <CircleX size={14} aria-hidden="true" />;
    case "info":
      return <Info size={14} aria-hidden="true" />;
  }
}

function collectQuietTools(
  servers: ReturnType<typeof useToolGuide>["servers"],
  activities: readonly GuideActivity[],
) {
  const called = new Set<string>();
  for (const entry of activities) {
    if (entry.kind !== "tool") continue;
    if (entry.tool) called.add(entry.tool.toLowerCase());
    if (entry.server && entry.tool) called.add(`${entry.server}.${entry.tool}`.toLowerCase());
  }
  const offTools: Array<{
    readonly serverName: string;
    readonly toolName: string;
    readonly rule: "off" | "ask" | "allow";
  }> = [];
  const otherTools: Array<{
    readonly serverName: string;
    readonly toolName: string;
    readonly rule: "off" | "ask" | "allow";
  }> = [];
  for (const server of servers) {
    for (const tool of server.tools) {
      const fullKey = `${server.name}.${tool.name}`.toLowerCase();
      if (called.has(tool.name.toLowerCase()) || called.has(fullKey)) continue;
      const row = { serverName: server.name, toolName: tool.name, rule: tool.rule };
      if (tool.rule === "off") offTools.push(row);
      else if (tool.access === "write") otherTools.push(row);
    }
  }
  return [...offTools, ...otherTools].slice(0, MAX_QUIET_TOOLS);
}

export function GuideActivityIndex() {
  const gt = useGT();
  const { activities, activity, loading, project, selectActivity, servers, showDetail } =
    useToolGuide();
  const [filter, setFilter] = useState<GuideActivityFilter>("all");

  const counts = countGuideActivities(activities);
  const visible = filterGuideActivities(activities, filter);
  const quietTools = collectQuietTools(servers, activities);

  const filterButtons: ReadonlyArray<{
    readonly id: GuideActivityFilter;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: gt`All`, count: counts.all },
    { id: "tool", label: gt`Tools`, count: counts.tool },
    { id: "setting", label: gt`Settings`, count: counts.setting },
    { id: "message", label: gt`Messages`, count: counts.message },
  ];

  return (
    <div data-guide-activity="">
      <div className="ax-h">
        <h2>{gt`Activity`}</h2>
        <span className="ax-hsub">{gt`This thread`}</span>
        <span className="ax-grow" />
      </div>

      <div className="ax-filt" role="group" aria-label={gt`Filter activity`}>
        {filterButtons.map((item) => {
          const active = filter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={active ? "ax-fon" : undefined}
              aria-pressed={active}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
              <em>{item.count}</em>
            </button>
          );
        })}
      </div>

      <div className="ax-acts">
        {loading && activities.length === 0 ? (
          <p className="ax-acts-empty">{gt`Loading activity…`}</p>
        ) : visible.length === 0 ? (
          <p className="ax-acts-empty">
            {activities.length === 0
              ? gt`No activity recorded for this thread yet.`
              : gt`No matching activity in this filter.`}
          </p>
        ) : (
          visible.map((entry) => {
            const selected = activity?.id === entry.id;
            const shortTime = formatActivityShortClock(entry.at);
            const durationText = formatActivityDuration(entry.durationMs);
            return (
              <button
                key={entry.id}
                type="button"
                className={selected ? "ax-act ax-sel" : "ax-act"}
                aria-pressed={selected}
                onClick={() => {
                  selectActivity(entry.id);
                  showDetail();
                }}
              >
                <span className="ax-time">{shortTime}</span>
                <span className={`ax-node ${nodeClassFor(entry)}`} aria-hidden="true" />
                <span className="ax-actc">
                  <span className="ax-actl">
                    <b>
                      {entry.kind === "tool" && entry.server ? (
                        <GuideToolIcon name={entry.server} size={13} />
                      ) : null}
                      <span>{entry.title}</span>
                    </b>
                    <span className="ax-kind">{kindBadgeLabel(entry, gt)}</span>
                  </span>

                  {entry.kind === "message" && entry.detail ? (
                    <q className="ax-quote">{entry.detail}</q>
                  ) : entry.status === "working" ? (
                    <span className="ax-actsub">
                      <span className="ax-run">
                        <LoaderCircle size={12} aria-hidden="true" />
                        {entry.detail || gt`Working`}
                      </span>
                    </span>
                  ) : entry.detail ? (
                    <span className="ax-actsub">{entry.detail}</span>
                  ) : null}

                  {entry.kind === "tool" &&
                  (durationText || entry.permission || entry.status !== "info") ? (
                    <span className="ax-facts">
                      {entry.status === "succeeded" ? (
                        <span className="ax-good">
                          <OkMark size={12} />
                          {gt`Succeeded`}
                        </span>
                      ) : entry.status === "failed" ? (
                        <span>
                          <CircleAlert size={12} aria-hidden="true" />
                          {gt`Failed`}
                        </span>
                      ) : null}
                      {durationText ? <span className="ax-mono">{durationText}</span> : null}
                      {entry.permission ? (
                        <span>
                          <ShieldCheck size={12} aria-hidden="true" />
                          {entry.permission}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })
        )}
      </div>

      {quietTools.length > 0 ? (
        <>
          <div className="ax-sub2">
            <span className="ax-label">{gt`Not called`}</span>
            <WaveRule />
          </div>
          {quietTools.map((tool) => (
            <div className="ax-quiet" key={`${tool.serverName}:${tool.toolName}`}>
              <span>
                <GuideToolIcon name={tool.serverName} size={12} />
                <span className="ax-mono">{tool.toolName}</span>
              </span>
              <span className="ax-lead" />
              <span>{tool.rule === "off" ? gt`Off for ${{ project }}` : gt`Not called`}</span>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

export function GuideActivityPage() {
  const gt = useGT();
  const { activity, agent, createDraft, openChat } = useToolGuide();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (id) => setCopiedId(id),
  });

  if (!activity) {
    return (
      <div data-guide-activity="">
        <p className="ap-empty-detail">{gt`Select an activity item to inspect its details.`}</p>
      </div>
    );
  }

  const requestText = buildCopyRequestText(activity);
  const requestEntries = parseRequestEntries(activity.request);
  const durationText = formatActivityDuration(activity.durationMs);
  const startClock = formatActivityClock(activity.at, true);
  const startMs = Date.parse(activity.at);
  const endIso =
    activity.durationMs !== null && Number.isFinite(startMs)
      ? new Date(startMs + activity.durationMs).toISOString()
      : null;
  const endClock = endIso ? formatActivityClock(endIso, true) : null;
  const resultBytes = formatActivityBytes(activity.result);
  const permTone = permissionToneFor(activity);
  const canHandoff = canCreateActivityHandoff(activity);
  const copied = isCopied && copiedId === activity.id;
  const halfDuration =
    activity.durationMs !== null ? formatActivityDuration(activity.durationMs / 2) : null;

  const kicker =
    activity.kind === "tool"
      ? gt`Tool call by ${{ agent }}`
      : activity.kind === "message"
        ? gt`Message in thread`
        : gt`Setting or permission event`;

  return (
    <div
      data-guide-activity=""
      style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
    >
      <section className="ap-hd3">
        <div className="ap-hd3t">
          <span className="ap-kick">{kicker}</span>
          <h2>
            {activity.server ? <GuideToolIcon name={activity.server} size={22} /> : null}
            {activity.server && activity.tool ? (
              <>
                <span>{activity.server}</span>
                <span className="ap-dot" aria-hidden="true" />
                <code>{activity.tool}</code>
              </>
            ) : activity.tool ? (
              <code>{activity.tool}</code>
            ) : (
              <span>{activity.title}</span>
            )}
          </h2>
          <p className="ap-state">
            <span className={activity.status === "succeeded" ? "ap-ok" : undefined}>
              {statusIcon(activity.status)}
              {statusLabel(activity.status, gt)}
            </span>
            {durationText ? (
              <>
                <span className="ap-sep" aria-hidden="true" />
                <span>{durationText}</span>
              </>
            ) : null}
            {startClock ? (
              <>
                <span className="ap-sep" aria-hidden="true" />
                <span>{startClock}</span>
              </>
            ) : null}
            {activity.detail ? (
              <>
                <span className="ap-sep" aria-hidden="true" />
                <span>{activity.detail}</span>
              </>
            ) : null}
          </p>
        </div>
        <span className="ap-acts">
          <button type="button" className="ap-lnk" onClick={() => openChat()}>
            <MessageSquareText size={14} aria-hidden="true" />
            {gt`Open in chat`}
          </button>
          {requestText ? (
            <button
              type="button"
              className="ap-btn ap-quiet ap-sm"
              onClick={() => copyToClipboard(requestText, activity.id)}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              {copied ? gt`Copied` : gt`Copy request`}
            </button>
          ) : null}
        </span>
      </section>

      {durationText && startClock && endClock ? (
        <section className="ap-timing" aria-label={gt`Actual duration`}>
          <div className="ap-ruler">
            {RULER_TICKS.map((tick) => (
              <span
                key={tick}
                className={tick % 5 === 0 ? "ap-major" : undefined}
                style={{ left: `${(tick * 10) / 3}%` }}
              />
            ))}
            <i className="ap-span ap-s3" style={{ left: 0, width: "100%" }} />
          </div>
          <div className="ap-tlab">
            <span style={{ left: 0 }}>{gt`Started · ${{ time: startClock }}`}</span>
            <span className="ap-end">
              {gt`Finished · ${{ time: endClock }} · ${{ duration: durationText }}`}
            </span>
          </div>
          <div className="ap-scale">
            <span>0</span>
            <span>{halfDuration ?? ""}</span>
            <span>{durationText}</span>
          </div>
        </section>
      ) : null}

      <section className="ap-split">
        <div className="ap-req">
          <h4>
            <ArrowUpFromLine size={14} aria-hidden="true" />
            {gt`Request`}
          </h4>
          {requestEntries ? (
            <dl className="ap-args">
              {requestEntries.map((entry) => (
                <div key={entry.key}>
                  <dt>{entry.key}</dt>
                  <dd>{entry.value}</dd>
                </div>
              ))}
            </dl>
          ) : requestText ? (
            <pre data-guide-activity-pre="">{requestText}</pre>
          ) : (
            <p className="ap-why">{gt`No request payload recorded.`}</p>
          )}

          <h4 style={{ marginTop: 18 }}>
            <ShieldCheck size={14} aria-hidden="true" />
            {gt`Permission`}
          </h4>
          <div className="ap-perm" data-perm-tone={permTone}>
            <PermissionStamp tone={permTone} />
            <div>
              <b>{activity.permission ? activity.permission : gt`No permission event recorded`}</b>
              <span>
                {activity.permission
                  ? activity.tool
                    ? `${activity.server ? `${activity.server} · ` : ""}${activity.tool}`
                    : gt`Recorded with this activity`
                  : gt`No matching approval or rule event was attached.`}
              </span>
            </div>
          </div>
        </div>

        <div className="ap-res">
          <h4>
            <ArrowDownToLine size={14} aria-hidden="true" />
            {gt`Result`}
            {resultBytes ? <span>{resultBytes}</span> : null}
          </h4>
          <article className="ap-ticket">
            <div className="ap-tk-top">
              <span>
                {activity.server ? <GuideToolIcon name={activity.server} size={13} /> : null}
                {activity.server ?? activity.tool ?? kindBadgeLabel(activity, gt)}
              </span>
              <span className={activity.status === "succeeded" ? "ap-open" : undefined}>
                {statusLabel(activity.status, gt)}
              </span>
              <span>{startClock}</span>
            </div>
            <h5>{activity.title}</h5>
            {activity.result ? (
              <pre data-guide-activity-pre="">{activity.result}</pre>
            ) : activity.detail ? (
              <p>{activity.detail}</p>
            ) : (
              <p>{gt`No result output recorded.`}</p>
            )}
            <div className="ap-tk-meta">
              <span>
                {activity.tool === "command_execution"
                  ? gt`Raw command logs are omitted.`
                  : gt`Secrets are stripped before display.`}
              </span>
            </div>
          </article>
          <svg
            className="ap-tear"
            width="100%"
            height={9}
            viewBox="0 0 400 9"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={TEAR_PATH} strokeWidth={0.8} />
          </svg>
        </div>
      </section>

      <footer className="ap-used">
        <CornerDownRight size={15} aria-hidden="true" />
        <span>
          {canHandoff
            ? gt`Create a handoff using only this redacted tool result.`
            : gt`Open the source thread to inspect the full conversation.`}
        </span>
        <span className="ap-grow" />
        {canHandoff ? (
          <button
            type="button"
            className="ap-btn ap-quiet ap-sm"
            onClick={() => createDraft(undefined, activity.id)}
          >
            <Send size={14} aria-hidden="true" />
            {gt`Create handoff`}
          </button>
        ) : null}
      </footer>
    </div>
  );
}
