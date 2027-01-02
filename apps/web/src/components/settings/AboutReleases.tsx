import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, HistoryIcon } from "lucide-react";

import { DESKTOP_DOWNLOAD_URL } from "../../branding";
import { openIssueReport } from "../issueReport/issueReportState";
import { Button } from "../ui/button";
import { PreferenceSection } from "./AdvancedSettings";
import { SettingsSection } from "./settingsLayout";

const repository = "https://github.com/ExtraHighEffort-Labs/codeQomposer";

export function AboutReleases() {
  const gt = useGT();
  const milestones = [
    [
      "0.2.3",
      gt`One sidebar and more room on phones`,
      gt`Find projects, Needs you and PRs & Issues in one sidebar. Add codeQomposer to your phone’s Home Screen, share files in Team Chat and review desktop updates from a paired browser.`,
    ],
    [
      "0.2.2",
      gt`One chat per role and live handoffs`,
      gt`Continue the same conversation in Studio Room or at a teammate’s desk. Turn on Auto-collaborate to let teammates pass work to each other. Stop one teammate or the whole team at any time.`,
    ],
    [
      "0.2.1",
      gt`Studio Room and shared Swarms`,
      gt`Chat with your project team in Studio Room, approve handoffs and send a saved design to a teammate to build. Follow the shared Swarm board from any chat and start the next Swarm in the same conversation.`,
    ],
    [
      "0.2.0",
      gt`Role memory and faster history search`,
      gt`Each role now has one ongoing chat and a memory note you can edit. Search finds sections deep in long notes, and large conversation histories and pull request watches take less work to update.`,
    ],
    [
      "0.1.1",
      gt`Agent Team`,
      gt`Give each project a team of roles, approve handoffs between them and see which role you’re talking to. New profiles start focused, and Knowledge delivery is more dependable.`,
    ],
    [
      "0.1.0",
      gt`Knowledge Vault and Swarm`,
      gt`Share project notes and split work across agents. Prototype in Design Mode, run Workflows and Releases, and get signed in-app updates.`,
    ],
    [
      "0.0.031",
      gt`First Light`,
      gt`Set up Windows, connect an existing subscription and review an update or rollback.`,
    ],
    [
      "0.0.030",
      gt`Almanac and Pocket`,
      gt`Schedule work, review runs and respond to approvals from another device.`,
    ],
    [
      "0.0.029",
      gt`Workspace handoff`,
      gt`Reconnect to remote work and move a workspace between devices.`,
    ],
    ["0.0.028", gt`Machines`, gt`Pair a machine, check its connection and manage remote access.`],
    ["0.0.027", gt`Project tools`, gt`Inspect generated artifacts and hand off work.`],
    ["0.0.026", gt`Usage`, gt`Review account limits and recover stopped runs.`],
    ["0.0.025", gt`Runs`, gt`Follow runs across projects and choose an account when resuming.`],
    ["0.0.024", gt`Agent activity`, gt`Follow and steer individual agents in chat.`],
    ["0.0.023", gt`Workspace`, gt`Open files, Preview, terminal and reviews beside chat.`],
    [
      "0.0.022",
      gt`Model comparisons`,
      gt`Compare and combine model responses in one conversation.`,
    ],
    [
      "0.0.021",
      gt`Pinned feedback`,
      gt`Review feedback from a website preview in the conversation.`,
    ],
    ["0.0.020", gt`Responsive previews`, gt`Compare screen sizes and pin feedback to a page.`],
    ["0.0.019", gt`Preview versions`, gt`Compare saved versions without leaving chat.`],
    ["0.0.018", gt`Settings and shortcuts`, gt`Customize shortcuts for a project.`],
    [
      "0.0.017",
      gt`Search and Inbox`,
      gt`Find conversations and open finished site previews automatically.`,
    ],
    ["0.0.016", gt`Live replies`, gt`Follow replies in a refreshed conversation workspace.`],
    ["0.0.015", gt`Worktree comparisons`, gt`Compare models in separate worktrees.`],
    ["0.0.014", gt`Saved revisions`, gt`Edit tasks and return to earlier revisions.`],
    ["0.0.013", gt`Planning in chat`, gt`Request and refine a plan in the conversation.`],
    ["0.0.012", gt`Task history`, gt`Follow tasks and compare their results in chat.`],
    ["0.0.011", gt`Task revisions`, gt`Revise a task alongside its original review.`],
    ["0.0.010", gt`Save recovery`, gt`Recover changes to review findings after a save fails.`],
    ["0.0.009", gt`Review decisions`, gt`Prepare and save a decision draft from the Inbox.`],
    ["0.0.008", gt`Terminal`, gt`Work in a terminal alongside the conversation.`],
    ["0.0.007", gt`Changes and reviews`, gt`Inspect changes and review pull requests.`],
    ["0.0.006", gt`Conversation workspace`, gt`Brought Chat, Preview and Inbox together.`],
    [
      "0.0.004–005",
      gt`Review recovery`,
      gt`Kept review evidence and recovered interrupted requests.`,
    ],
    ["0.0.003", gt`Development checkpoint`, gt`Recorded a pause in early development.`],
    ["0.0.002", gt`Background permissions`, gt`Applied permission checks to unattended commands.`],
    ["0.0.001", gt`First numbered branch`, gt`Started the numbered codeQomposer release series.`],
  ] as const;

  return (
    <SettingsSection id="release-highlights" title={gt`Recent highlights`} variant="plain">
      <ol data-cq-about-history="">
        {milestones.slice(0, 3).map(([version, name, description]) => (
          <li key={version}>
            <strong>
              {name} · {version}
            </strong>
            <p>{description}</p>
          </li>
        ))}
      </ol>
      <PreferenceSection
        id="release-history"
        title={gt`Release history`}
        summary={gt`Show earlier milestones.`}
        icon={HistoryIcon}
        onDemand
      >
        <ol data-cq-about-history="">
          {milestones.slice(3).map(([version, name, description]) => (
            <li key={version}>
              <span>{version}</span>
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
      <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={openIssueReport}>
        <T>Report a problem</T>
      </Button>
    </div>
  );
}
