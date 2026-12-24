/* oxlint-disable shadcn/no-unknown-classes -- These classes belong to the lazy First Light stylesheet. */
import { ArrowRight, GitBranch, ShieldCheck } from "lucide-react";
import { useGT, plural, part } from "gt-react";
import { useId, useState } from "react";

import type { LocalProfile } from "./firstLightTypes";
import "./FirstLightWelcome.css";

const MAX_VISIBLE_PROJECTS = 3;

export interface FirstLightWelcomeProps {
  readonly profile: LocalProfile;
  readonly onContinue: (choice: "resume" | "fresh") => void;
}

export function FirstLightWelcome({ profile, onContinue }: FirstLightWelcomeProps) {
  const gt = useGT();
  const groupName = useId();
  const hasExistingProfile =
    profile.projects.length > 0 || profile.resume !== null || profile.draftCount > 0;
  const [choiceOverride, setChoiceOverride] = useState<"resume" | "fresh" | null>(null);
  const choice: "resume" | "fresh" = !hasExistingProfile ? "fresh" : (choiceOverride ?? "resume");

  const machine = profile.machine.trim();
  const user = profile.user?.trim() ?? "";
  const kicker = hasExistingProfile
    ? machine.length > 0
      ? gt`Your profile on ${{ machine }}`
      : gt`Your profile on this PC`
    : machine.length > 0
      ? gt`Getting started on ${{ machine }}`
      : gt`Getting started on this PC`;
  const heading = hasExistingProfile
    ? user.length > 0
      ? gt`Welcome back, ${{ user }}.`
      : gt`Welcome back.`
    : user.length > 0
      ? gt`Welcome, ${{ user }}.`
      : gt`Welcome.`;
  const lede = hasExistingProfile
    ? gt`Pick up where you left off on this PC or start fresh.`
    : gt`No earlier work was found on this PC. You’ll start with a clean workspace.`;

  const totalChats = profile.projects.reduce((sum, project) => sum + project.chats, 0);
  const summaryParts: string[] = [];
  if (profile.projects.length > 0) {
    summaryParts.push(
      gt`${plural(
        { count: profile.projects.length },
        {
          one: part`${{ count: profile.projects.length }} project`,
          other: part`${{ count: profile.projects.length }} projects`,
        },
      )}`,
    );
    summaryParts.push(
      gt`${plural(
        { count: totalChats },
        {
          one: part`${{ count: totalChats }} chat`,
          other: part`${{ count: totalChats }} chats`,
        },
      )}`,
    );
  }
  if (profile.draftCount > 0) {
    summaryParts.push(
      gt`${plural(
        { count: profile.draftCount },
        {
          one: part`${{ count: profile.draftCount }} unsent draft`,
          other: part`${{ count: profile.draftCount }} unsent drafts`,
        },
      )}`,
    );
  }
  const summaryLine = summaryParts.join(" · ");

  const visibleProjects = profile.projects.slice(0, MAX_VISIBLE_PROJECTS);
  const hiddenProjectCount = profile.projects.length - visibleProjects.length;
  const hasProjects = visibleProjects.length > 0;
  const hasResume = profile.resume !== null;
  const showPreview = hasProjects || hasResume;
  const singlePreviewColumn = hasProjects !== hasResume;

  return (
    <>
      <main className="ap-main">
        <header className="ap-head">
          <p className="ap-kick">{kicker}</p>
          <h1 className="ap-h">{heading}</h1>
          <p className="ap-lede">{lede}</p>
        </header>

        <div className="ap-choices" role="radiogroup" aria-label={gt`Choose how to start`}>
          {hasExistingProfile ? (
            <div className={choice === "resume" ? "ap-slip ap-choice ap-sel" : "ap-slip ap-choice"}>
              <label className="ap-chead fl-welcome-head">
                <input
                  className="fl-welcome-sr"
                  type="radio"
                  name={groupName}
                  value="resume"
                  checked={choice === "resume"}
                  onChange={() => setChoiceOverride("resume")}
                />
                <span
                  className={choice === "resume" ? "ap-radio ap-on" : "ap-radio"}
                  aria-hidden="true"
                />
                <span>
                  <span className="ap-ct fl-welcome-block">{gt`Use my profile on this PC`}</span>
                  <span className="ap-sub fl-welcome-block">{summaryLine}</span>
                </span>
              </label>

              {showPreview ? (
                <div
                  className={
                    singlePreviewColumn ? "ap-preview fl-welcome-preview-single" : "ap-preview"
                  }
                >
                  {hasProjects ? (
                    <ul className="ap-proj fl-welcome-projects">
                      {visibleProjects.map((project, index) => (
                        <li key={project.id} className={index === 0 ? "ap-psel" : undefined}>
                          <span className="ap-pn fl-welcome-wrap">{project.name}</span>
                          <span className="ap-pc">
                            {gt`${plural(
                              { count: project.chats },
                              {
                                one: part`${{ count: project.chats }} chat`,
                                other: part`${{ count: project.chats }} chats`,
                              },
                            )}`}
                          </span>
                          {index === 0 ? <span className="ap-ring">{gt`Opens first`}</span> : null}
                        </li>
                      ))}
                      {hiddenProjectCount > 0 ? (
                        <li>
                          <span className="ap-pc">
                            {gt`${plural(
                              { count: hiddenProjectCount },
                              {
                                one: part`+${{ count: hiddenProjectCount }} more project`,
                                other: part`+${{ count: hiddenProjectCount }} more projects`,
                              },
                            )}`}
                          </span>
                        </li>
                      ) : null}
                    </ul>
                  ) : null}

                  {profile.resume !== null ? (
                    <div className="ap-resume">
                      <p className="ap-rt fl-welcome-wrap">{profile.resume.title}</p>
                      {profile.resume.branch !== null ? (
                        <p className="ap-branch">
                          <GitBranch size={13} strokeWidth={1.8} aria-hidden="true" />
                          <span className="ap-mono fl-welcome-wrap">{profile.resume.branch}</span>
                        </p>
                      ) : null}
                      {profile.resume.draft !== null ? (
                        <div className="ap-draft">
                          <p className="fl-welcome-wrap">{profile.resume.draft}</p>
                          <span>{gt`Unsent draft · stays in the composer`}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className={choice === "fresh" ? "ap-slip ap-choice ap-sel" : "ap-slip ap-choice"}>
            <label className="ap-chead fl-welcome-head">
              <input
                className="fl-welcome-sr"
                type="radio"
                name={groupName}
                value="fresh"
                checked={choice === "fresh"}
                onChange={() => setChoiceOverride("fresh")}
              />
              <span
                className={choice === "fresh" ? "ap-radio ap-on" : "ap-radio"}
                aria-hidden="true"
              />
              <span>
                <span className="ap-ct fl-welcome-block">{gt`Start fresh`}</span>
                <span className="ap-sub fl-welcome-block">
                  {hasExistingProfile
                    ? gt`Your earlier profile stays on this PC, untouched.`
                    : gt`Begin with a clean workspace on this PC.`}
                </span>
              </span>
            </label>
          </div>
        </div>
      </main>

      <footer className="ap-foot">
        <div className="ap-footl">
          <span className="ap-note">
            <ShieldCheck size={16} strokeWidth={1.7} aria-hidden="true" />
            {gt`Nothing is resent or run on launch.`}
          </span>
        </div>
        <div className="ap-footr">
          <button
            type="button"
            className="ap-btn ap-pri fl-welcome-btn"
            onClick={() => onContinue(choice)}
          >
            <span>{gt`Continue to choose an agent`}</span>
            <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </footer>
    </>
  );
}
