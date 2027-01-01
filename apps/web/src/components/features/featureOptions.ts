import type { FeatureKey } from "@t3tools/contracts";
import { msg } from "gt-react";
import {
  BookOpenIcon,
  CalendarClockIcon,
  LampDeskIcon,
  OrbitIcon,
  PenToolIcon,
  UsersRoundIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";

export interface FeatureOption {
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIcon;
}

export const FEATURE_OPTIONS: Readonly<Record<FeatureKey, FeatureOption>> = {
  design: {
    label: msg("Design Mode"),
    description: msg("Visual canvas and pins"),
    icon: PenToolIcon,
  },
  swarm: {
    label: msg("Swarm"),
    description: msg("Multi-agent Specs, parallel workers and Headroom"),
    icon: OrbitIcon,
  },
  knowledge: {
    label: msg("Knowledge Vault"),
    description: msg("Note browser, pins and Obsidian sync"),
    icon: BookOpenIcon,
  },
  roles: {
    label: msg("Agent Team"),
    description: msg("Named specialists for each project that hand work to each other"),
    icon: UsersRoundIcon,
  },
  studioRoom: {
    label: msg("Studio Room"),
    description: msg("A shared room and group chat for each project. Uses Agent Team"),
    icon: LampDeskIcon,
  },
  workflows: {
    label: msg("Workflows, Releases & Production"),
    description: msg("Sidebar shortcuts and project pipelines"),
    icon: WorkflowIcon,
  },
  automations: {
    label: msg("Automations & Devices"),
    description: msg("Schedules, webhooks and device tools"),
    icon: CalendarClockIcon,
  },
};
