import type { ServerProviderFeatureSupport } from "@t3tools/contracts";

import type { ZCodeDoctorReport } from "./doctor.ts";
import type { ZCodeCatalog } from "./probe.ts";
import { ZCODE_DESKTOP_RELEASE } from "./release.ts";

type Feature = ServerProviderFeatureSupport;

/** Controls that ZCode has only as commands, in the order Settings lists them. */
const COMMAND_FEATURES: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  /** The first one must be there; the text names all of them. */
  readonly commands: readonly [string, ...string[]];
  readonly needsVerifiedRuntime?: true;
}> = [
  { id: "budgets", label: "Request budgets", commands: ["budget"] },
  { id: "memory", label: "Project memory", commands: ["memory"] },
  {
    id: "checkpoints",
    label: "ZCode checkpoints",
    commands: ["checkpoint", "checkpoints", "restore"],
  },
  { id: "recovery", label: "Recovery after a crash", commands: ["recover", "journal"] },
  { id: "loops", label: "Repeated step protection", commands: ["loops"] },
  {
    id: "isolation",
    label: "Worker isolation",
    commands: ["isolation"],
    needsVerifiedRuntime: true,
  },
  {
    id: "verification",
    label: "Checks after changes",
    commands: ["verify"],
    needsVerifiedRuntime: true,
  },
  { id: "diagnostics", label: "Diagnostics", commands: ["compatibility", "diagnose", "support"] },
];

const named = (commands: ReadonlyArray<string>) => {
  const names = commands.map((command) => `/${command}`);
  const last = names.pop()!;
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
};

const desktopName = (report: ZCodeDoctorReport, unknown = "this version of ZCode Desktop") =>
  report.desktopVersion === null ? unknown : `ZCode Desktop ${report.desktopVersion}`;

/** Why worker controls are missing, and the only thing that brings them back. */
export const limitedModeText = (report: ZCodeDoctorReport) =>
  `${desktopName(report, "This version of ZCode Desktop")} is not the version the adapter was checked with, ${ZCODE_DESKTOP_RELEASE.version}. Chats work, but the controls for worker agents, worker isolation and checks after changes are missing.`;

/** Read from what the running adapter answered, never from its version number. */
export function zcodeFeatureSupport(
  report: ZCodeDoctorReport,
  catalog: ZCodeCatalog,
): ReadonlyArray<Feature> {
  const { initializeResult, configOptions } = catalog;
  const v2 = initializeResult.protocolVersion === 2;
  const agent = initializeResult.agentCapabilities;
  const session = agent?.sessionCapabilities;
  const options = new Set(configOptions.map((option) => option.id));
  const commands = new Set(catalog.commands.map((command) => command.name));
  const needsV2 = "This adapter version answers with an older protocol. Update the ZCode adapter.";
  const available = (id: string, label: string): Feature => ({ id, label, status: "available" });
  const when = (id: string, label: string, supported: boolean, detail: string): Feature =>
    supported ? available(id, label) : { id, label, status: "unavailable", detail };

  return [
    report.verified
      ? {
          ...available("worker-controls", "Worker controls"),
          detail:
            report.runtime === "retained"
              ? `Uses the adapter's saved copy of ZCode ${report.runtimeVersion ?? ZCODE_DESKTOP_RELEASE.version}, because the adapter was not checked with ${desktopName(report)}.`
              : report.runtimeNote?.startsWith("A copy is retained") === true
                ? "The adapter saved a copy of this version, so they keep working after ZCode Desktop updates."
                : "The adapter saves a copy of this version during your first conversation, so they keep working after ZCode Desktop updates.",
        }
      : {
          id: "worker-controls",
          label: "Worker controls",
          status: "limited",
          detail: limitedModeText(report),
        },
    v2
      ? {
          id: "steering",
          label: "Messages while it works",
          status: "limited",
          detail:
            "Text reaches the running reply at its next step. A message with an attachment stops the reply and starts a new one.",
        }
      : {
          id: "steering",
          label: "Messages while it works",
          status: "unavailable",
          detail: needsV2,
        },
    v2 && options.has("teamwork")
      ? {
          id: "subagents",
          label: "Worker agents",
          status: report.verified ? "available" : "limited",
          detail: report.verified
            ? "Turn on Agent teamwork beside the model. Workers use your plan."
            : "Turn on Agent teamwork beside the model. Workers use your plan, and their number and model can't be limited with this ZCode Desktop version.",
        }
      : { id: "subagents", label: "Worker agents", status: "unavailable", detail: needsV2 },
    {
      id: "fork",
      label: "Fork a conversation",
      status: "limited",
      detail:
        "The new chat gets its history from codeQomposer, and your files stay as they are. ZCode's own fork is not used, because it can undo changes in your project.",
    },
    when("extra-folders", "Additional folders", session?.additionalDirectories != null, needsV2),
    when("rename", "Rename in ZCode too", v2 && session?.title != null, needsV2),
    when(
      "images",
      "Images",
      agent?.promptCapabilities?.image === true,
      "This adapter version does not accept images.",
    ),
    ...(options.has("routing")
      ? [
          {
            ...available("routing", "Model routing"),
            detail: "Set it beside the model. /routing explains each choice.",
          },
        ]
      : []),
    ...COMMAND_FEATURES.flatMap(
      ({ id, label, commands: names, needsVerifiedRuntime }): ReadonlyArray<Feature> => {
        if (!commands.has(names[0])) return [];
        return needsVerifiedRuntime && !report.verified
          ? [
              {
                id,
                label,
                status: "unavailable",
                detail: `Needs ZCode Desktop ${ZCODE_DESKTOP_RELEASE.version}.`,
              },
            ]
          : [
              {
                id,
                label,
                status: "limited",
                detail: `Managed with ${named(names)} in the chat.`,
              },
            ];
      },
    ),
    {
      id: "plan-allowance",
      label: "Plan allowance",
      status: "limited",
      detail: "Shown after you allow usage access for ZCode. /quota shows it in the chat.",
    },
    {
      id: "delete",
      label: "Delete a ZCode conversation",
      status: session?.delete == null ? "unavailable" : "limited",
      detail:
        session?.delete == null
          ? needsV2
          : "Hides it from codeQomposer and the adapter. ZCode keeps its own history file.",
    },
    {
      id: "text-generation",
      label: "Titles and commit messages",
      status: "unavailable",
      detail: "Another provider writes them, so ZCode never uses your plan in the background.",
    },
    {
      id: "sign-out",
      label: "Change account or sign out",
      status: "unavailable",
      detail: "The sign-in belongs to ZCode Desktop. Change the account or sign out there.",
    },
  ];
}
