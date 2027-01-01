import { useAtomValue } from "@effect/atom-react";
import { isFeatureManaged } from "@t3tools/client-runtime/state/server";
import type { FeatureKey } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, Undo2Icon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { activeProjectRefAtom } from "~/state/activeProject";
import { useAutoCollaborate } from "~/state/autoCollaborate";
import { useFeaturesEnvironmentId, useFeatureSettings } from "~/state/features";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { FEATURE_OPTIONS } from "./features/featureOptions";
import { useFeatureKeys } from "./features/useFeatureControls";

const FEATURE_SEARCH_TERMS: Readonly<Record<FeatureKey, ReadonlyArray<string>>> = {
  design: ["design", "prototypes", "mockups", "sketches", "wireframes", "canvas", "pins"],
  swarm: [
    "swarm",
    "specs",
    "specifications",
    "tickets",
    "tasks",
    "parallel agents",
    "multi-agent",
    "workers",
    "headroom",
    "capacity",
  ],
  knowledge: ["knowledge", "notes", "vaults", "obsidian", "markdown", "wiki", "memory"],
  roles: [
    "agent team",
    "roles",
    "role-based agents",
    "roster",
    "teammates",
    "specialists",
    "personas",
    "handoffs",
  ],
  studioRoom: ["studio room", "group chat", "team chat", "workstations", "focus chat"],
  workflows: ["workflows", "releases", "production", "pipelines", "deployments", "alerts"],
  automations: [
    "automations",
    "schedules",
    "scheduled tasks",
    "webhooks",
    "cron",
    "recurring",
    "almanac",
    "calendar",
    "devices",
    "simulators",
    "emulators",
  ],
};

const AUTO_COLLABORATE_SEARCH_TERMS = [
  "auto-collaborate",
  "automatic handoffs",
  "agent team",
  "team chat",
  "ask me",
  "approve handoffs",
];

/** Turns Auto-collaborate on or off for the project on screen, and hands the choice back. */
function useAutoCollaborateItems(searching: boolean): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const control = useAutoCollaborate(useAtomValue(activeProjectRefAtom));
  if (!searching || control === null) return [];
  const { on, overridden, machineDefault, managedBy, canEdit, pending, save } = control;
  const blocked =
    managedBy !== null
      ? gt`Managed by ${{ organization: managedBy }}.`
      : pending
        ? gt`Saving…`
        : canEdit
          ? null
          : gt`This connection cannot change this setting.`;
  const shared = {
    kind: "action",
    searchTerms: AUTO_COLLABORATE_SEARCH_TERMS,
    disabled: blocked !== null,
    keepOpen: true,
  } as const;
  const items: CommandPaletteActionItem[] = [
    {
      ...shared,
      value: "action:auto-collaborate",
      title: on
        ? gt`Turn off Auto-collaborate for this project`
        : gt`Turn on Auto-collaborate for this project`,
      description:
        blocked ??
        (on
          ? gt`Handoffs between roles will wait for your approval again`
          : gt`Roles hand work to each other without asking you first`),
      icon: <UsersRoundIcon className={ITEM_ICON_CLASS} />,
      run: async () => save(!on),
    },
  ];
  if (overridden) {
    items.push({
      ...shared,
      value: "action:auto-collaborate-inherit",
      title: gt`Use the machine's Auto-collaborate setting`,
      description:
        blocked ??
        (machineDefault
          ? gt`On for this machine: roles hand work over without asking`
          : gt`Off for this machine: handoffs wait for your approval`),
      icon: <Undo2Icon className={ITEM_ICON_CLASS} />,
      run: async () => save(null),
    });
  }
  return items;
}

/** The features to show, and while `searching` a row that turns on each one that is off. */
export function useCommandPaletteFeatures(searching: boolean) {
  const gt = useGT();
  const m = useMessages();
  const projectEnvironmentId = useAtomValue(activeProjectRefAtom)?.environmentId;
  // The machine the switches save to, so its policy and grants decide what is offered.
  const environmentId = useFeaturesEnvironmentId(projectEnvironmentId) ?? undefined;
  const { features, canEdit, pending, save } = useFeatureSettings(environmentId);
  const keys = useFeatureKeys(environmentId);
  const policy = useManagedPolicy(environmentId);
  const autoCollaborateItems = useAutoCollaborateItems(searching);
  const [requested, setRequested] = useState<ReadonlyArray<FeatureKey>>([]);
  // A feature turned on from this search keeps its row, which confirms the change.
  const offered = searching ? keys.filter((key) => !features[key] || requested.includes(key)) : [];
  const items = offered.map((key): CommandPaletteActionItem => {
    const on = features[key];
    const option = FEATURE_OPTIONS[key];
    const Icon = on ? CheckIcon : option.icon;
    const feature = m(option.label);
    const locked =
      !on && policy !== undefined && isFeatureManaged(policy, features, key)
        ? gt`Managed by ${{ organization: policy.organization }}.`
        : null;
    return {
      kind: "action",
      value: `action:enable-feature:${key}`,
      searchTerms: FEATURE_SEARCH_TERMS[key],
      title: on ? gt`${{ feature }} enabled` : gt`Enable ${{ feature }}`,
      description:
        locked ??
        (on || (canEdit && !pending)
          ? m(option.description)
          : pending
            ? gt`Saving…`
            : gt`This connection cannot change features.`),
      icon: <Icon className={ITEM_ICON_CLASS} />,
      disabled: on || pending || !canEdit || locked !== null,
      keepOpen: true,
      run: async () => {
        setRequested((current) => [...current, key]);
        save({ [key]: true });
      },
    };
  });
  return { features, items: [...items, ...autoCollaborateItems] };
}
