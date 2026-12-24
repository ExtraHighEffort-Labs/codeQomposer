import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, HistoryIcon } from "lucide-react";

import { DESKTOP_DOWNLOAD_URL } from "../../branding";
import { Button } from "../ui/button";
import { PreferenceSection } from "./AdvancedSettings";
import { SettingsSection } from "./settingsLayout";

const repository = "https://github.com/ExtraHighEffort-Labs/codeQomposer";

export function AboutReleases() {
  const gt = useGT();
  const milestones = [
    [
      "031",
      gt`First Light`,
      gt`Set up Windows, connect an existing subscription and review an update or rollback.`,
    ],
    [
      "030",
      gt`Almanac and Pocket`,
      gt`Schedule work, review runs and respond to approvals from another device.`,
    ],
    [
      "029",
      gt`Workspace handoff`,
      gt`Reconnect to remote work and move a workspace between devices.`,
    ],
    ["028", gt`Machines`, gt`Pair a machine, check its connection and manage remote access.`],
    ["027", gt`Project tools`, gt`Inspect generated artifacts and hand off work.`],
    ["026", gt`Usage`, gt`Review account limits and recover stopped runs.`],
    ["025", gt`Runs`, gt`Follow runs across projects and choose an account when resuming.`],
    ["024", gt`Agent activity`, gt`Follow and steer individual agents in chat.`],
    ["023", gt`Workspace`, gt`Open files, Preview, terminal and reviews beside chat.`],
    ["022", gt`Model comparisons`, gt`Compare and combine model responses in one conversation.`],
    ["021", gt`Pinned feedback`, gt`Review feedback from a website preview in the conversation.`],
    ["020", gt`Responsive previews`, gt`Compare screen sizes and pin feedback to a page.`],
    ["019", gt`Preview versions`, gt`Compare saved versions without leaving chat.`],
    ["018", gt`Settings and shortcuts`, gt`Customize shortcuts for a project.`],
    [
      "017",
      gt`Search and Inbox`,
      gt`Find conversations and open finished site previews automatically.`,
    ],
    ["016", gt`Live replies`, gt`Follow replies in a refreshed conversation workspace.`],
    ["015", gt`Worktree comparisons`, gt`Compare models in separate worktrees.`],
    ["014", gt`Saved revisions`, gt`Edit tasks and return to earlier revisions.`],
    ["013", gt`Planning in chat`, gt`Request and refine a plan in the conversation.`],
    ["012", gt`Task history`, gt`Follow tasks and compare their results in chat.`],
    ["011", gt`Task revisions`, gt`Revise a task alongside its original review.`],
    ["010", gt`Save recovery`, gt`Recover changes to review findings after a save fails.`],
    ["009", gt`Review decisions`, gt`Prepare and save a decision draft from the Inbox.`],
    ["008", gt`Terminal`, gt`Work in a terminal alongside the conversation.`],
    ["007", gt`Changes and reviews`, gt`Inspect changes and review pull requests.`],
    ["006", gt`Conversation workspace`, gt`Brought Chat, Preview and Inbox together.`],
    ["004–005", gt`Review recovery`, gt`Kept review evidence and recovered interrupted requests.`],
    ["003", gt`Development checkpoint`, gt`Recorded a pause in early development.`],
    ["002", gt`Background permissions`, gt`Applied permission checks to unattended commands.`],
    ["001", gt`First numbered branch`, gt`Started the numbered codeQomposer release series.`],
  ] as const;

  return (
    <SettingsSection id="release-highlights" title={gt`Recent highlights`} variant="plain">
      <ol data-cq-about-history="">
        {milestones.slice(0, 2).map(([version, name, description]) => (
          <li key={version}>
            <strong>
              {name} · 0.0.{version}
            </strong>
            <p>{description}</p>
          </li>
        ))}
      </ol>
      <PreferenceSection
        id="release-history"
        title={gt`Release history`}
        summary={gt`Show earlier milestones from before the public beta.`}
        icon={HistoryIcon}
        onDemand
      >
        <ol data-cq-about-history="">
          {milestones.slice(2).map(([version, name, description]) => (
            <li key={version}>
              <span>0.0.{version}</span>
              <strong>{name}</strong>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </PreferenceSection>
      <div data-cq-about-links="">
        <Button
          size="sm"
          variant="outline"
          render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
        >
          <T>Releases</T>
          <ArrowUpRightIcon aria-hidden />
        </Button>
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/general" hash="app-updates" replace />}
        >
          <T>Update preferences</T>
        </Button>
      </div>
    </SettingsSection>
  );
}

export function AboutHelp() {
  return (
    <div data-cq-about-links="">
      <Button
        size="sm"
        variant="outline"
        render={
          <a
            href={repository + "/blob/HEAD/docs/README.md"}
            target="_blank"
            rel="noreferrer noopener"
          />
        }
      >
        <T>Documentation</T>
        <ArrowUpRightIcon aria-hidden />
      </Button>
      <Button
        size="sm"
        variant="outline"
        render={<a href={repository + "/issues/new"} target="_blank" rel="noreferrer noopener" />}
      >
        <T>Report a problem</T>
        <ArrowUpRightIcon aria-hidden />
      </Button>
    </div>
  );
}
