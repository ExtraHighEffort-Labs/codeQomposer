import type * as EffectAcpSchema from "effect-acp/compat";

type Notification = EffectAcpSchema.SessionNotification;

const ACCESS_DENIED =
  /^(?:Error: )?sandbox-local: windows-acl (workspace|temp) grant\b.*\(Win32 5\): grantWrite\(([^"\p{Cc}]+)\)/u;

const comparable = (folder: string) =>
  folder.replaceAll("/", "\\").replace(/\\+$/u, "").toLowerCase();

/**
 * Finds the folder whose permissions Harness's Windows sandbox was not allowed to change, when a
 * command failed for that. The user is shown a command for it and any tool can return this text,
 * so it only counts from Harness's own shells and only picks one of the conversation's folders.
 */
export function makeRefusedSandboxFolder(folders: {
  readonly workspace: ReadonlyArray<string>;
  readonly temp: ReadonlyArray<string>;
}) {
  const shellCalls = new Set<string>();
  return ({ sessionId, update }: Notification): string | undefined => {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
      return undefined;
    }
    const call = `${sessionId}:${update.toolCallId}`;
    // The adapter gives this kind to `pwsh` and `bash` alone, and only when a call begins.
    if (update.kind === "execute") shellCalls.add(call);
    if (update.status !== "failed" && update.status !== "completed") return undefined;
    if (!shellCalls.delete(call) || update.status !== "failed") return undefined;
    const output = update.rawOutput;
    const [, kind, folder] = (typeof output === "string" && ACCESS_DENIED.exec(output)) || [];
    if (folder === undefined) return undefined;
    // Harness makes itself a new temporary folder each time, so only the one around it can be granted.
    const [refused, known] =
      kind === "temp"
        ? [folder.replace(/[\\/]dsh-[^\\/]+$/u, ""), folders.temp]
        : [folder, folders.workspace];
    return known.find((candidate) => comparable(candidate) === comparable(refused));
  };
}

/** Double quotes work in every Windows shell. PowerShell would expand these characters in them. */
const quoteArgument = (text: string) =>
  /[$`“”„]/u.test(text) ? `'${text.replace(/['‘’‚‛]/gu, "$&$&")}'` : `"${text}"`;

/** The command that gives the user full control of a folder. Only ever shown, never run. */
export const fullControlCommand = (folder: string, account: string) =>
  // A closing quote after a backslash would be read as part of the path.
  `icacls ${quoteArgument(folder.endsWith("\\") ? `${folder}.` : folder)} /grant ${quoteArgument(`${account}:(OI)(CI)F`)}`;

export const sandboxNotice = (
  sessionId: string,
  folder: string,
  account: string,
): Notification => ({
  sessionId,
  update: {
    sessionUpdate: "notice",
    severity: "warning",
    title: "Windows stopped this command before it ran, so it changed no files.",
    description: [
      `In Auto-accept edits, DeepSeek Harness limits which files commands can change. To set that up it needs full control of ${folder}, and your Windows account does not have it. Commands will keep failing here until you choose one of these:`,
      "- Supervised: commands run but cannot change files, and DeepSeek Harness asks before it edits a file.\n- Full access: commands run without this limit.\n- Keep Auto-accept edits: give your account full control of the folder. Open PowerShell, run the command below, then send your message again. If Windows denies access, open PowerShell as administrator.",
      fullControlCommand(folder, account),
    ].join("\n\n"),
  },
});
