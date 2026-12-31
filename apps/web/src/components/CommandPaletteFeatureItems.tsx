import { useAtomValue } from "@effect/atom-react";
import { isFeatureManaged } from "@t3tools/client-runtime/state/server";
import type { FeatureKey } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { activeProjectRefAtom } from "~/state/activeProject";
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
  return { features, items };
}
