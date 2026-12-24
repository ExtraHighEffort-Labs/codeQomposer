import { msg, type Msg } from "gt-react";
import {
  ActivityIcon,
  BlocksIcon,
  CalendarClockIcon,
  SquarePenIcon,
  FileDiffIcon,
  FolderCogIcon,
  FolderPlusIcon,
  HomeIcon,
  InboxIcon,
  MessageCircleQuestionMarkIcon,
  MessagesSquareIcon,
  MonitorSmartphoneIcon,
  NetworkIcon,
  PanelsTopLeftIcon,
  SettingsIcon,
  SquareTerminalIcon,
  type LucideIcon,
} from "lucide-react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { type WorkspaceDestinationId, type WorkspaceGroupId } from "./WorkspaceExplorer.logic";

export const WORKSPACE_GROUP_TITLES: Record<WorkspaceGroupId, string | Msg> = {
  project: msg({ context: "group of workspace destinations" })`Project`,
  development: msg({ context: "group of workspace destinations" })`Development`,
  preferences: msg({ context: "group of workspace destinations" })`Preferences`,
};

export const WORKSPACE_DESTINATION_COPY: Record<
  WorkspaceDestinationId,
  { readonly title: string; readonly hint: string; readonly icon: LucideIcon }
> = {
  home: {
    title: msg("Project overview"),
    hint: msg("Your work and conversations"),
    icon: HomeIcon,
  },
  chat: {
    title: msg("Conversations"),
    hint: msg("Browse conversation history"),
    icon: MessagesSquareIcon,
  },
  runs: {
    title: msg("Live"),
    hint: msg("Follow runs across projects, compare results and resume work"),
    icon: NetworkIcon,
  },
  tools: {
    title: msg("Library"),
    hint: msg("Find artifacts and open their source conversations"),
    icon: BlocksIcon,
  },
  machines: {
    title: msg("Connections"),
    hint: msg("See connected machines, pairing, routes, workspaces and access"),
    icon: MonitorSmartphoneIcon,
  },
  automations: {
    title: msg("Automations"),
    hint: msg("Plan scheduled tasks, inspect webhooks and review runs"),
    icon: CalendarClockIcon,
  },
  "add-project": {
    title: msg("Add project"),
    hint: msg("Open a folder, clone a repository or create a new project."),
    icon: FolderPlusIcon,
  },
  new: {
    title: msg("New conversation"),
    hint: msg("Start a new thread in this project"),
    icon: SquarePenIcon,
  },
  inbox: {
    title: msg("Needs you"),
    hint: msg("Questions, approvals and requests"),
    icon: InboxIcon,
  },
  requests: {
    title: msg("Agent requests"),
    hint: msg("Answer in the conversation"),
    icon: MessageCircleQuestionMarkIcon,
  },
  live: {
    title: msg("Live activity"),
    hint: msg("Follow running agents and queued messages"),
    icon: ActivityIcon,
  },
  changes: {
    title: msg("Changes"),
    hint: msg("Review the diff and pin notes"),
    icon: FileDiffIcon,
  },
  preview: {
    title: msg("Preview"),
    hint: msg("Try the app, compare screens and add notes"),
    icon: PanelsTopLeftIcon,
  },
  terminal: {
    title: msg("Terminal"),
    hint: msg("Run commands and read their output"),
    icon: SquareTerminalIcon,
  },
  pull: {
    title: msg("Pull requests"),
    hint: msg("Review code, activity and checks"),
    icon: PullRequestGlyph.pullRequest,
  },
  settings: {
    title: msg("Settings"),
    hint: msg("Appearance, shortcuts and providers"),
    icon: SettingsIcon,
  },
  projects: {
    title: msg("Project defaults"),
    hint: msg("Manage projects and worktrees"),
    icon: FolderCogIcon,
  },
};
