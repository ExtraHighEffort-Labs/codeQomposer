/* oxlint-disable shadcn/no-unknown-classes -- These classes belong to the lazy First Light stylesheet. */
import { useGT } from "gt-react";
import { ArrowRight, Check, Info, RotateCw, TriangleAlert, Undo2 } from "lucide-react";
import { useId } from "react";

import type { LocalProfile, MaintenanceReview } from "./firstLightTypes";
import {
  formatCount,
  type MaintenanceBlocker,
  normalizeReleaseNotes,
  resolveDraftProjectLabel,
  resolveMaintenanceReadiness,
  summarizeLocalWork,
} from "./FirstLightMaintenance.logic";
import "./FirstLightMaintenance.css";

type ReadinessItem = {
  readonly key: string;
  readonly ok: boolean;
  readonly title: string;
  readonly detail: string;
};

export function FirstLightMaintenance({
  mode,
  review,
  profile,
  activeRuns,
  draftsSaved,
  problem,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly mode: "update" | "rollback";
  readonly review: MaintenanceReview;
  readonly profile: LocalProfile;
  readonly activeRuns: number;
  readonly draftsSaved: boolean;
  readonly problem?: string | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const id = useId();

  const currentLabel = review.current.trim() || gt`current build`;
  const targetLabel = review.target.trim() || gt`target build`;
  const reviewDate = review.date.trim();
  const currentDate = review.currentDate?.trim() || null;
  const targetDate = review.targetDate?.trim() || null;

  const readiness = resolveMaintenanceReadiness({
    mode,
    review,
    activeRuns,
    draftsSaved,
    busy,
  });
  const work = summarizeLocalWork(profile);
  const draftProject = resolveDraftProjectLabel(profile, work.drafts);

  const handleConfirm = () => {
    if (!readiness.canConfirm || problem) return;
    onConfirm();
  };

  const blockerText = (blocker: MaintenanceBlocker): string => {
    switch (blocker) {
      case "unverified":
        return mode === "update"
          ? gt`The ${{ version: targetLabel }} package could not be verified.`
          : gt`The ${{ version: targetLabel }} build could not be verified.`;
      case "active-runs":
        if (readiness.activeRunCount === null) {
          return gt`Confirm no agents are running before restarting.`;
        }
        return readiness.activeRunCount === 1
          ? gt`Wait for 1 active agent run to finish.`
          : gt`Wait for ${{ count: formatCount(readiness.activeRunCount) }} active agent runs to finish.`;
      case "unsaved-drafts":
        return gt`Save your drafts before restarting.`;
      case "incompatible":
        return gt`Your local profile is not compatible with ${{ version: targetLabel }}.`;
    }
  };

  const blockerMessage =
    problem ??
    (!busy && readiness.blockers.length > 0 ? readiness.blockers.map(blockerText).join(" ") : null);

  const blockerId = `${id}-blocker`;
  const nonRetainedId = `${id}-non-retained`;

  if (mode === "update") {
    const notes = normalizeReleaseNotes(review.notes);
    const activeRunDetail =
      readiness.activeRunCount === null
        ? gt`Confirm no agents are running before restarting.`
        : readiness.activeRunCount === 1
          ? gt`Wait for it to finish before restarting.`
          : gt`Wait for them to finish before restarting.`;
    const activeRunItem: ReadinessItem =
      readiness.activeRunCount === 0
        ? {
            key: "runs",
            ok: true,
            title: gt`No agents running`,
            detail: gt`Nothing is interrupted`,
          }
        : readiness.activeRunCount === 1
          ? {
              key: "runs",
              ok: false,
              title: gt`1 agent running`,
              detail: activeRunDetail,
            }
          : readiness.activeRunCount === null
            ? {
                key: "runs",
                ok: false,
                title: gt`Agent status unavailable`,
                detail: activeRunDetail,
              }
            : {
                key: "runs",
                ok: false,
                title: gt`${{ count: formatCount(readiness.activeRunCount) }} agents running`,
                detail: activeRunDetail,
              };

    const draftItem: ReadinessItem = draftsSaved
      ? work.drafts === 1
        ? {
            key: "drafts",
            ok: true,
            title: gt`Draft saved`,
            detail: draftProject
              ? gt`${{ project: draftProject }}, in the composer`
              : gt`Saved in the composer`,
          }
        : work.drafts !== null && work.drafts > 1
          ? {
              key: "drafts",
              ok: true,
              title: gt`Drafts saved`,
              detail: gt`${{ count: formatCount(work.drafts) }} drafts in the composer`,
            }
          : {
              key: "drafts",
              ok: true,
              title: work.drafts === 0 ? gt`No unsaved drafts` : gt`Drafts saved`,
              detail: gt`Ready to restart`,
            }
      : {
          key: "drafts",
          ok: false,
          title: work.drafts === 1 ? gt`Draft not saved` : gt`Drafts not saved`,
          detail:
            work.drafts === 1
              ? gt`Save your draft before restarting.`
              : work.drafts !== null && work.drafts > 1
                ? gt`Save your ${{ count: formatCount(work.drafts) }} drafts before restarting.`
                : gt`Finish saving drafts before restarting.`,
        };

    const readyItems: ReadonlyArray<ReadinessItem> = [
      review.verified
        ? {
            key: "checksum",
            ok: true,
            title: gt`Checksum matched`,
            detail: gt`SHA-256 of the ${{ version: targetLabel }} download`,
          }
        : {
            key: "checksum",
            ok: false,
            title: gt`Checksum not verified`,
            detail: gt`The ${{ version: targetLabel }} package could not be verified. Update is blocked.`,
          },
      activeRunItem,
      draftItem,
      review.retained
        ? {
            key: "retained",
            ok: true,
            title: gt`${{ version: currentLabel }} kept`,
            detail: gt`Return to it from Settings`,
          }
        : {
            key: "retained",
            ok: false,
            title: gt`${{ version: currentLabel }} not kept`,
            detail: gt`You won’t be able to roll back to it from Settings.`,
          },
    ];

    const describedBy = [!review.retained ? nonRetainedId : null, blockerMessage ? blockerId : null]
      .filter((value): value is string => value !== null)
      .join(" ");

    return (
      <>
        <main className="ap-main" aria-busy={busy || undefined}>
          <header className="ap-head">
            <p className="ap-kick">
              {reviewDate ? gt`${{ date: reviewDate }} · Downloaded` : gt`Downloaded`}
            </p>
            <h1 className="ap-h">{gt`A new build is ready`}</h1>
            <p className="ap-lede">
              {gt`Restart when it suits you. Nothing installs until you choose to.`}
            </p>
          </header>
          <div className="ap-p4grid">
            <article className="ap-book">
              <div className="ap-spine" aria-hidden="true" />
              <div className="ap-leaf">
                <h2 className="ap-sliph">{gt`Release notes`}</h2>
                <p className="ap-vers ap-mono">
                  {currentLabel}{" "}
                  <span role="img" aria-label={gt`to`}>
                    <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
                  </span>{" "}
                  {targetLabel}
                </p>
                {notes.length > 0 ? (
                  <ol className="ap-notes">
                    {notes.map((note) => (
                      <li key={note.key}>
                        <span className="ap-num" aria-hidden="true">
                          {note.numeral}.
                        </span>
                        <div>
                          {note.title ? <p className="ap-nt">{note.title}</p> : null}
                          {note.detail ? <p className="ap-sub">{note.detail}</p> : null}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="ap-sub flm-notes-empty">
                    {gt`No release notes were included for this build.`}
                  </p>
                )}
              </div>
            </article>
            <section className="ap-ready">
              <h2 className="ap-colh">{gt`Before you restart`}</h2>
              <ul>
                {readyItems.map((item) => (
                  <li key={item.key}>
                    <span
                      className={item.ok ? "ap-tick" : "ap-tick flm-tick-warn"}
                      aria-hidden="true"
                    >
                      {item.ok ? (
                        <Check size={13} strokeWidth={2.4} />
                      ) : (
                        <TriangleAlert size={13} strokeWidth={2.2} />
                      )}
                    </span>
                    <div>
                      <p className="ap-val">{item.title}</p>
                      <p className="ap-sub">{item.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          {!review.retained ? (
            <p id={nonRetainedId} className="ap-caution flm-caution">
              <TriangleAlert size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {gt`${{ version: currentLabel }} won’t be kept on this PC. You won’t be able to roll back from Settings after updating.`}
              </span>
            </p>
          ) : null}
          {blockerMessage ? (
            <p id={blockerId} className="ap-caution flm-caution">
              <TriangleAlert size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>{blockerMessage}</span>
            </p>
          ) : null}
        </main>
        <footer className="ap-foot">
          <div className="ap-footl">
            <button type="button" className="ap-btn ap-ghost" disabled={busy} onClick={onCancel}>
              {gt`Later`}
            </button>
          </div>
          <div className="ap-footr">
            <button
              type="button"
              className="ap-btn ap-pri"
              disabled={!readiness.canConfirm || Boolean(problem)}
              aria-describedby={describedBy || undefined}
              onClick={handleConfirm}
            >
              <RotateCw size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{busy ? gt`Restarting…` : gt`Restart and update`}</span>
            </button>
          </div>
        </footer>
      </>
    );
  }

  const workParts = [
    work.projects === 1 ? gt`1 project` : gt`${{ count: formatCount(work.projects) }} projects`,
    work.chats === null
      ? null
      : work.chats === 1
        ? gt`1 chat`
        : gt`${{ count: formatCount(work.chats) }} chats`,
    work.drafts === null
      ? null
      : work.drafts === 1
        ? gt`1 draft`
        : gt`${{ count: formatCount(work.drafts) }} drafts`,
  ].filter((part): part is string => part !== null);

  const targetNodeSub = review.verified
    ? targetDate
      ? gt`${{ date: targetDate }} · kept on this PC`
      : gt`Kept on this PC`
    : targetDate
      ? gt`${{ date: targetDate }} · not verified`
      : gt`Not verified`;

  const currentNodeSub = currentDate
    ? gt`${{ date: currentDate }} · installed now`
    : gt`Installed now`;

  const changesSub = review.retained
    ? gt`${{ current: currentLabel }} is replaced by ${{ target: targetLabel }}. You can reinstall ${{ current: currentLabel }} from Settings.`
    : gt`${{ current: currentLabel }} is replaced by ${{ target: targetLabel }}. ${{ current: currentLabel }} is not kept on this PC.`;

  const agentSummary =
    readiness.activeRunCount === 0
      ? gt`No active runs`
      : readiness.activeRunCount === 1
        ? gt`1 active run`
        : readiness.activeRunCount === null
          ? gt`Active run status unavailable`
          : gt`${{ count: formatCount(readiness.activeRunCount) }} active runs`;

  return (
    <>
      <main className="ap-main">
        <header className="ap-head">
          <p className="ap-kick">
            {reviewDate ? gt`${{ date: reviewDate }} · Roll back` : gt`Roll back`}
          </p>
          <h1 className="ap-h">{gt`Return to ${{ version: targetLabel }}`}</h1>
          <p className="ap-lede">{gt`Review what changes before codeQomposer restarts.`}</p>
        </header>
        <div className="ap-line" aria-hidden="false">
          <svg className="ap-arc" width="640" height="96" viewBox="0 0 640 96" aria-hidden="true">
            <path
              className="flm-arc-dashed"
              d="M488 58 C452 6 188 6 152 58"
              fill="none"
              strokeWidth="1.4"
              strokeDasharray="4 4"
            />
            <path
              className="flm-arc-arrow"
              d="M146 49 l6 10 l9-7"
              fill="none"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path className="flm-arc-axis" d="M40 76 H600" strokeOpacity=".22" />
            <circle className="flm-arc-target" cx="152" cy="76" r="8" />
            <circle className="flm-arc-target-core" cx="152" cy="76" r="3" />
            <circle className="flm-arc-current" cx="488" cy="76" r="8" strokeWidth="1.6" />
          </svg>
          <span className="ap-arcl">{gt`Roll back`}</span>
          <div className="ap-node ap-n1">
            <p className="ap-mono ap-nv">{targetLabel}</p>
            <p className="ap-sub">{targetNodeSub}</p>
          </div>
          <div className="ap-node ap-n2">
            <p className="ap-mono ap-nv">{currentLabel}</p>
            <p className="ap-sub">{currentNodeSub}</p>
          </div>
        </div>
        <div className="ap-ledger">
          <section>
            <h2 className="ap-colh">{gt`Changes`}</h2>
            <div className="ap-chg">
              <p className="ap-val">{gt`The app build`}</p>
              <p className="ap-sub">{changesSub}</p>
            </div>
          </section>
          <section>
            <h2 className="ap-colh">{gt`Stays as it is`}</h2>
            <dl className="ap-keep">
              <div>
                <dt>{gt`Local profile`}</dt>
                <dd className={review.compatible ? undefined : "flm-warn-text"}>
                  {review.compatible
                    ? gt`Compatible with ${{ version: targetLabel }}`
                    : gt`Not compatible with ${{ version: targetLabel }}`}
                </dd>
              </div>
              <div>
                <dt>{gt`Your work`}</dt>
                <dd>{workParts.join(" · ")}</dd>
              </div>
              <div>
                <dt>{gt`Files and Git`}</dt>
                <dd>{gt`Branches and commits untouched`}</dd>
              </div>
              <div>
                <dt>{gt`Agents`}</dt>
                <dd className={readiness.activeRunCount === 0 ? undefined : "flm-warn-text"}>
                  {agentSummary}
                </dd>
              </div>
            </dl>
          </section>
        </div>
        <p className="ap-caution flm-caution">
          <Info size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>
            {gt`Only the app rolls back. Your files, commits and chats stay as they are.`}
          </span>
        </p>
        {blockerMessage ? (
          <p id={blockerId} className="ap-caution flm-caution">
            <TriangleAlert size={15} strokeWidth={1.8} aria-hidden="true" />
            <span>{blockerMessage}</span>
          </p>
        ) : null}
      </main>
      <footer className="ap-foot">
        <div className="ap-footl">
          <button type="button" className="ap-btn ap-ghost" disabled={busy} onClick={onCancel}>
            {gt`Cancel`}
          </button>
        </div>
        <div className="ap-footr">
          <button
            type="button"
            className="ap-btn ap-pri"
            disabled={!readiness.canConfirm || Boolean(problem)}
            aria-describedby={blockerMessage ? blockerId : undefined}
            onClick={handleConfirm}
          >
            <Undo2 size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>{busy ? gt`Restarting…` : gt`Restart and roll back`}</span>
          </button>
        </div>
      </footer>
    </>
  );
}
