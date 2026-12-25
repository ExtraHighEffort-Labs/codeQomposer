import type { ServerProviderSlashCommand } from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/compat";

/** ZCode's own words assume its docs; these say what a command is for in the composer's menu. */
const DESCRIPTIONS: Readonly<Record<string, string>> = {
  auto: "Work toward a goal on its own. Uses plan requests until it is done, paused or stopped",
  budget: "Cap how many model requests this chat, the project or its workers may still make",
  changes: "Compare the project with a saved checkpoint",
  checkpoint: "Save the project's files so you can go back to them",
  checkpoints: "List the saved checkpoints",
  compact: "Summarize the conversation and reduce context usage",
  compatibility: "Show which ZCode version runs and whether all controls work with it",
  diagnose: "Check the sign-in, the connection and requests that are still running",
  isolation: "Choose where worker agents may write, and review or apply their changes",
  journal: "Look through actions that were cut off, and confirm what happened",
  loops: "See why ZCode paused repeated steps, then resume or stop them",
  memory: "Manage what ZCode remembers about this project",
  quota: "Show what is left of your Z.ai plan. Contacts Z.ai",
  recover: "Show work that was interrupted and how to continue it",
  restore: "Preview going back to a checkpoint, then confirm it",
  routing: "See or change how ZCode picks a model for each message",
  stats: "Show requests, tokens, timings and worker activity",
  support: "Save a local report for a bug, without your messages or files",
  team: "Manage worker agents and the tasks they share",
  verify: "Choose which checks run after ZCode changes files",
};

/**
 * Left out of the menu because codeQomposer has its own control for each, and one set here would be
 * overwritten by it. `/resume` would also swap in a conversation that belongs to another thread.
 */
const REPLACED = new Set(["fork", "mode", "model", "rename", "resume", "thought"]);

/** Commands the adapter answers by itself, also in the middle of a reply. */
const ANSWERED_LOCALLY =
  /^\/(?:approvals|budget|changes|checkpoints?|compatibility|context|diagnose|evidence|handoff|isolation|journal|loops|mcp|memory|preset|quota|recover|restore|routing|stats|support|team|terminals|verify)(?:\s|$)/iu;
/** These start work only when a goal follows. */
const GOAL_CONTROL = /^\/(?:auto|goal)(?:\s+(?:status|pause|stop|clear))?\s*$/iu;
export const isZCodeLocalCommand = (text: string) => {
  const command = text.trimStart();
  return ANSWERED_LOCALLY.test(command) || GOAL_CONTROL.test(command);
};

export function zcodeSlashCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set(REPLACED);
  return commands.flatMap((command) => {
    const name = command.name.trim();
    if (name === "" || seen.has(name)) return [];
    seen.add(name);
    const description = DESCRIPTIONS[name] ?? command.description.trim();
    const hint = command.input?.hint.trim();
    return [
      { name, ...(description ? { description } : {}), ...(hint ? { input: { hint } } : {}) },
    ];
  });
}
