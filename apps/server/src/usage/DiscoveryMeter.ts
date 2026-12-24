// Offline: discovery before a task turn's first successful edit, from provider event logs or
// replay transcripts. The product never calls it. The share is of input spent up to that edit,
// not the share attributable to search results. What is not established is "MISSING", never 0.
import { PLANNED_TASK_PROMPT_LEAD } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type Provider = "claude" | "codex";
type Missing = "MISSING";
/** What the log confirms about a tool call. A denied call never ran. */
type Outcome = "succeeded" | "denied" | "failed" | "unknown";
/** Where an edit's targets are: all inside the workspace, all outside it, or not established. */
type Place = "inside" | "outside" | "edit_target_unknown" | "workspace_unknown";

interface InputTokens {
  readonly total: number;
  readonly uncached: number | Missing;
  readonly cacheRead: number | Missing;
  /** Codex's protocol always reports 0, which is not a measurement of cache creation. */
  readonly cacheWrite: number | "protocol_default";
}

interface DiscoveryCounts {
  readonly read: number;
  readonly search: number;
  readonly list: number;
  readonly shellRead: number;
  readonly total: number;
}

interface DiscoveryTurn {
  readonly index: number;
  readonly plannedTask: {
    readonly taskId: string;
    readonly revision: number;
    readonly form: "full" | "reference";
  } | null;
  /** Characters of the message that started the turn, as sent. */
  readonly deliveredTextChars: number | Missing;
  readonly completed: boolean;
  /** The first workspace edit whose outcome confirms success. */
  readonly firstEdit: { readonly tool: string } | null;
  /**
   * Edits before it that are not a confirmed workspace edit: denied, failed, of unknown outcome,
   * or with a target that is not established; the whole turn's when there is none.
   */
  readonly attemptedEditsBeforeFirstEdit: ReadonlyArray<{
    readonly tool: string;
    readonly outcome: Outcome;
    readonly target?: "unknown";
  }>;
  /** Edits wholly outside the workspace before it, which do not end the window; likewise. */
  readonly outsideWorkspaceEdits: ReadonlyArray<{
    readonly tool: string;
    readonly paths: ReadonlyArray<string>;
    readonly outcome: Outcome;
  }>;
  readonly discoveryBeforeFirstEdit: DiscoveryCounts | Missing;
  readonly unclassifiedShellBeforeFirstEdit: number | Missing;
  /** Commands that write but are not counted as an edit; the whole turn's when there is none. */
  readonly shellWritesBeforeFirstEdit: ReadonlyArray<{
    readonly command: string;
    readonly outcome: Outcome;
  }>;
  /**
   * Tools that are neither discovery nor edits, unknown ones included, by name; the whole turn's
   * when there is no first edit. MISSING when a record that cannot be read may hide one.
   */
  readonly otherToolsBeforeFirstEdit: Readonly<Record<string, number>> | Missing;
  readonly inputBeforeFirstEdit: InputTokens | Missing;
  readonly totalInput: InputTokens | Missing;
  readonly shareOfInputBeforeFirstEdit: number | Missing;
  readonly flags: ReadonlyArray<string>;
  readonly missingReasons: ReadonlyArray<string>;
}

interface DiscoveryReport {
  readonly version: 1;
  readonly provider: Provider | null;
  readonly basis: string;
  readonly classifier: string;
  readonly unreadableRecords: number;
  readonly turns: ReadonlyArray<DiscoveryTurn>;
}

const BASIS: Record<Provider, string> = {
  claude:
    "Main agent only. A turn is its prompt's run plus the runs of the steers and plan restores merged into it, at most one per prompt: once it has as many results as prompts it is over, and later records are left out (later_activity_ignored). Turn boundaries are an allowlist. A wake of the provider is possible once the log shows: (a) a call, any subagent's or ignored run's included, to a tool that is not wake-safe, or to a wake-safe one whose input cannot be read or sets run_in_background (wake-safe in the foreground: Read, Glob, Grep, LS, NotebookRead, Edit, Write, MultiEdit, NotebookEdit, TodoWrite, WebFetch, WebSearch, ExitPlanMode, AskUserQuestion, Bash, Task and Agent; so Monitor, ScheduleWakeup, CronCreate, SendMessage, TaskStop, PowerShell, every mcp__ tool and any tool the meter does not know count); (b) wake evidence: a system record other than init, status, thinking_tokens, commands_changed, ui_invalidate, session_title_changed or a SessionStart hook (task records count), a result whose origin is given and is not human, a command_lifecycle record other than started or completed (queued counts), a summarised prompt.offer (it may be a prompt, a steer or a plan restore), or a record type, or a record the client sends, that the meter does not model; (c) a record that may be a run's: an unreadable record, or a summarised assistant record or result. Every turn whose prompt comes after that is reported not completed with every value MISSING (turn_boundary_unknown); so is a turn in which wake evidence other than a queued record comes after its prompt and before its run's first record, a turn whose counted result has an origin that is given and not human, a turn in which a user-side record that cannot be read falls (a summarised prompt.offer, or an unreadable record not known to be the provider's: it may be a prompt, a steer or a plan restore), and the first turn of a log that does not begin at a session start, as is the turn the result of a run already under way is credited to: a log with a response, tool result, result, stream event, command_lifecycle or permission record before the first prompt it shows, or whose first record is that prompt (the product logs query.open before a session's first prompt). Otherwise the turn in which a wake first becomes possible keeps the rules here: a run after a result while one is still owed (a steer's or restore's) counts only when no wake was possible before it; else which run it is cannot be told, and the turn counts as not completed (turn_end_unknown). Runs are not tied to prompts by result origin, user_message_uuid or command_lifecycle; that is a possible later refinement, not implemented. A Task or Agent call, in the foreground too (in claude_subagent_resume_after_restart the agent's records follow its tool_result and it resumes in a later turn), or a record with parent_tool_use_id may still act in every later turn, whose window is then MISSING (subagent_activity_before_first_edit); so may background work (Monitor or run_in_background: background_activity_before_first_edit), which also makes a wake possible. Per response: input_tokens + cache_read_input_tokens + cache_creation_input_tokens, once per message id; a response without them, or with two values for one id, is MISSING. Input before the first edit: the sum up to the editing response, MISSING if any response in that window is. Turn total: the same fields of the turn's result usage, the provider's own total for the main agent's turn (its main loop only: Task subagents, sidechains and auxiliary or compaction calls are not in it), so it stands when a response is MISSING; its split into the three fields is the result's own and is not checked against the responses. A summarised result leaves completion and usage unknown (result_unreadable): the turn counts as not completed; discovery and the first edit stay as measured, and input before it, the turn total and share are MISSING. A summarised assistant record or an unreadable record may be a response that began a run, so the turn is not completed until a later result. Share: only when every response is readable and the responses add up to the turn total.",
  codex:
    "Main agent only. A turn is the one named by the answer to the client's turn/start or, before that answer, the next turn/started on its thread; when the answer then names another turn or is an error, the turn taken was not the client's (Codex starts a /goal continuation turn itself) and every value of it is MISSING (turn_boundary_unknown), and a turn/start answered with an error starts no turn. A turn/started with no turn/start waiting on its thread (a turn Codex started itself, or one whose turn/start is not in the log) is not reported, but its records count toward the thread-wide rules below like any turn's, and so do the items of a turn the log never shows starting (a log that begins mid-thread) when no turn/start waits on its thread. A turn/start sent while one with the same request id is unanswered shows an app-server session the log does not show starting: the earlier request is never paired with a later answer, and when it had not begun, which turn/start an answer or turn/started is for is not established, so that turn is MISSING (turn_boundary_unknown); initialize ends every request still pending. Per response: growth of the thread's total inputTokens (cached input included), which must equal that update's last.inputTokens. An update without its input totals or summarised over the log's size limit is MISSING, and so is the next growth, which spans it; a thread's first update has a known baseline only when its total equals its last (a first update with a last of 0 only sets the baseline). The baseline becomes unknown, with no re-anchoring, after a method that changes the thread's history (thread/revert, thread/rollback, thread/reverted, thread/compact/start, thread/compacted, thread/inject_items, or a contextCompaction item), after a method sent or received that the meter does not model (it models those the recorded fixtures show, and mcpServerStatus/list, app/list and turn/moderationMetadata, which the IE-3 pilot logs show), and after a total lower than the one before, for the thread the record names (every thread when it names none), and for every thread after a record that cannot be read: every later response of that thread is MISSING (usage_baseline_unknown). An update with the same total as the one before is skipped as a repeat only in the shape the 0.124 server sends at a turn's start (thread_fork_native_prior_turn): counted toward an open turn with no response, model output or tool item yet, and with the same last.inputTokens, last.cachedInputTokens and total cachedInputTokens; any other is MISSING (usage_total_mismatch). Model output (a tool item, agentMessage, reasoning or plan) after the last counted update, with no update after it before turn/completed, is a response without usage (response_usage_missing); an update after turn/completed is not counted, as in the ledger. Input before the first edit and the turn total are sums of responses, MISSING if any response in their window is; Codex reports no turn total of its own. Cache write is protocol_default. Agents and background work: a collabAgentToolCall or subAgentActivity item, another thread's turn or item records, an MCP call or a dynamic tool from an MCP server (one with a namespace) that is not allowlisted (the allowlist is empty), and any other dynamic tool but apply_patch may start or reach an agent; a command item with source unifiedExecInteraction, a terminalInteraction notification, a thread/backgroundTerminals/terminate request, and a command whose item has not completed (or whose completion is summarised) when the next turn begins show work that outlives its item. Either may still act in every later turn, whose window is then MISSING (subagent_activity_before_first_edit, background_activity_before_first_edit), flagged when seen; an unreadable record or a summarised item start may have been such a call, unflagged.",
};

const CLASSIFIER =
  "Workspace: Claude's system init cwd; Codex's turn/start cwd when it is an absolute path, else the cwd the server reported for the thread (thread/start, resume or fork answer, or thread/started) when the turn asked for the thread's own cwd; never a command's own cwd. Paths: \\ becomes /, . and .. are resolved, and a path is inside when it is the root or under it at a / boundary; drive-letter and UNC paths compare case-insensitively; a path inside only when case is ignored, of another style, with ~ in any component (a home directory or an 8.3 short name), or, in a shell word, using a variable ($ or %; an edit tool's path is literal, so $ and % in it are ordinary characters), and a shell word with a glob, are not established. A relative target resolves against the workspace or, for a Codex item that records one, the item's cwd, then plain `cd <path>` steps in the same command (cd written bare with one target word that does not start with -, no redirect, in a command whose every join is &&); any other directory change in the command (cd in any other form, chdir, pushd, popd, Set-Location and their aliases) leaves it unknown. Claude keeps the shell's directory between calls, so a relative target of any call, a file tool's too, is unknown after an earlier shell call (Bash, PowerShell or Monitor, a subagent's included) whose command may change directory, read on its tokens after quote and escape removal (cd, chdir, pushd, popd, Set-Location and their aliases as any word, or a command word, after assignments, builtin or command, that the tokenizer does not model, source and . included, since a sourced script may change directory), or cannot be read or tokenized, and in a session whose log shows added working directories (query.open additionalDirectories other than an empty list, hasExtraArgs, or a /add-dir prompt). The product's own logs show none of these (it does not log the directories it adds, it takes --add-dir out of the extra arguments, and the addDirectories of a permission answer are not read), so on product logs added directories are not visible and the shell tracking is all the meter has. Edits: Claude Edit/Write/MultiEdit (file_path) and NotebookEdit (notebook_path); Codex fileChange (each change's path and move_path) or an apply_patch call (its patch's file lines); either: shell apply_patch or a cat heredoc with a redirect. An edit with every target inside is a workspace edit; one with every target outside is listed in outsideWorkspaceEdits and does not end the window; any other has an unknown target (edit_target_unknown, or workspace_unknown without a workspace). A shell edit not wholly inside is a shell write, which also gives that reason when its targets are not established. The first edit is the first workspace edit whose outcome confirms success: Claude a tool_result without is_error; Codex item/completed status completed, for a command with exitCode 0. A shell edit's success counts only for one command or an && chain in the foreground: after ; || | & or a newline (heredoc bodies are data), or with run_in_background, through Claude's Monitor tool (a background shell) or moved to the background, its outcome is unknown. Denied, refused before it ran: Claude permission_denials (on their own), a tool_result_meta non_execution_kind permission-rule, user-rejected when the product denied that call's permission request (permission.response behavior deny), or 'User declined tool execution.' with no kind; a Claude call stopped, interrupted or cancelled after it began (any other kind, user-rejected without that denial, as a Stop gives a running call, or tool_use_result interrupted) or moved to the background (tool_use_result backgroundTaskId, or a launch notice) has an unknown outcome; any other error result, another refusal text included, is failed, so unlike a denied call a failed shell write, unclassified command or unknown tool still leaves the window MISSING (the conservative direction); Codex status declined, or a decline or cancel answer to an approval request of the same app-server session (reset at initialize) while the turn runs, unless the item reports its own final status; a decline for an item that then reports completed is unknown. Denied and failed edits are listed and do not end the window. The window is MISSING when, before the first edit, there is an edit of unknown outcome (edit_outcome_unknown_before_first_edit) or of unknown target that was not denied or failed, a shell write that was not denied (shell_write_before_first_edit, whatever its outcome), an unclassified shell command that was not denied (unclassified_shell_before_first_edit; still counted), a tool or item the meter does not model that was not denied (unknown_tool_before_first_edit; listed in otherToolsBeforeFirstEdit), subagent activity (subagent_activity_before_first_edit: Claude Task/Agent or a record with parent_tool_use_id; Codex collabAgentToolCall or subAgentActivity items or another thread's turn and item records), background work (background_activity_before_first_edit), carried from an earlier turn as the basis says, or an unreadable record. Known tools: Claude Read and NotebookRead (read), Grep (search), Glob and LS (list), the edit tools, Bash, PowerShell and Monitor by the shell rules, Task and Agent, and TodoWrite, WebFetch, WebSearch, ExitPlanMode and AskUserQuestion, which change no file and start nothing; Codex userMessage, agentMessage, reasoning and plan (no tool), commandExecution, fileChange, apply_patch (a dynamic tool not from an MCP server), collabAgentToolCall, subAgentActivity and webSearch (read-only, as the web_search fixture shows). An MCP tool (Claude's mcp__ tools; Codex's mcpToolCall and a dynamic tool from an MCP server, one with a namespace) is judged by the MCP read-only allowlist before its name, so one merely named apply_patch, Edit or Read is no edit or read; the allowlist is empty (t3_thread_read is not on it: the product marks it Readonly false, since reading a child's final result marks it delivered), so every MCP tool is unknown. Discovery counts read, search and list calls and shell reads whatever their outcome. A bash/sh/zsh -c or pwsh/powershell -Command wrapper is unwrapped, in its own dialect, only when its script is the one word that ends the command (quoted pieces joined); with anything after that word, a quote that never closes, $'…' or $\"…\", a backslash-newline inside double quotes, or, for a bash/sh/zsh wrapper, $( … ) or a backtick inside its double quotes (the shell that runs it substitutes them first), the wrapper stays and is unclassified. Claude's PowerShell tool is read with PowerShell's rules, any other command with bash's. Heredoc bodies (bash) and here-string bodies (PowerShell) are data and end at a line that is exactly their delimiter, unless the shell runs something in them: $( … ) or a backtick in a heredoc whose delimiter is not quoted, or $( … ), $var.method( or a backtick in an @\"…\"@ here-string, leaves the command unclassified; PowerShell ends a here-string at the first line that starts with its closing '@ or \"@ and runs the rest of that line, so a closing line with anything after the delimiter, blanks included, leaves the command unclassified. A command with a construct the tokenizer does not follow exactly as the shell does is unclassified as a whole: a comment, $'…' or $\"…\", command or process substitution, a backtick outside single quotes, a subshell, a brace group or brace expansion ({} alone is a word), <<- or <<<, a << inside quotes, escaped (\\<<) or without a plain delimiter, a backslash-newline inside double quotes or with a heredoc, a quote or heredoc that never closes, eval, exec, source, ., function, alias, trap, coproc, time, exit, return, logout or a compound-command keyword (if, for, while, until, case, select and their parts) as a command (exit, return and logout may stop the script before a later command runs); in PowerShell also a doubled quote inside quotes, <, any brace, --% and throw. Leading VAR=value assignments are skipped. Shell reads are an allowlist (ls cat head tail wc grep rg find sort and the like, sed only as -n with one N or M,N p script and then files, read-only git verbs); xargs and find -exec/-execdir/-ok/-okdir take the class of the command they run, an edit through them being a write; writes are redirects to any file but /dev/null (nul, NUL and $null included; >|, &> and >& with a word that is not a descriptor number or - write too), tee rm mv cp mkdir and the like, sed -i or --in-place, sort or tree -o (also in combined flags) or --output, uniq with an output file, find -delete, -fprint, -fprint0, -fprintf or -fls, diff --output, file -C or --compile, git's writing verbs and git --output; unclassified are git grep -O or --open-files-in-pager, rg --pre or --pre-glob and sort --compress-program (they run a program); a long option there counts as any prefix of it with a letter after the -- too (getopt_long and git accept them), any other sed script or flag (w, W and e write or run), git -c, and anything else (interpreters such as python, node, perl or ruby). Unreadable records (unreadableRecords): a line that is not a JSON object with at least one field, and a native record whose stage is decode_failed.";

const RESTORE_LEAD = "The conversation was compacted while task ";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const json = (text: string): unknown => Option.getOrUndefined(decodeJson(text));
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

type ShellClass = "read" | "edit" | "write" | "unclassified" | "neutral";
/** How a script is tokenized: bash's rules, or PowerShell's (where \ is no escape). */
type Dialect = "posix" | "powershell";

const words = (value: string) => new Set(value.split(" "));
const NEUTRAL = words("cd set-location pushd popd echo printf pwd true");
const READ = words(
  "ls dir cat head tail wc stat file tree which grep egrep fgrep rg find sed cut sort uniq nl tr diff get-content gc get-childitem gci select-string sls test-path get-item resolve-path measure-object select-object sort-object format-table format-list",
);
const WRITE = words(
  "tee rm mv cp mkdir rmdir touch chmod ln truncate set-content out-file add-content new-item remove-item move-item copy-item rename-item clear-content",
);
const GIT_READ = words("status log show diff ls-files ls-tree grep rev-parse blame cat-file");
const GIT_WRITE = words(
  "add commit checkout switch restore reset apply mv rm stash merge rebase pull clean am cherry-pick revert",
);
/** Words that change the shell's directory. Only a plain `cd <path>` is followed. */
const DIRECTORY = words("cd chdir pushd popd set-location sl push-location pop-location");
/**
 * Commands and keywords the tokenizer does not model: the whole command is unclassified. exit,
 * return and logout (in PowerShell exit, return and throw) may stop the script before a later
 * command runs, so a later command's reported success is not its own.
 */
const UNMODELLED = words(
  "eval exec source . function alias trap coproc if then elif else fi for while until do done case esac select time exit return logout throw",
);

interface Segment {
  readonly words: string[];
  /** Whether each word was written without quotes or escapes. */
  readonly bare: boolean[];
  readonly writesTo: string[];
  heredoc: boolean;
}

/**
 * Codex reports a command as `"…pwsh.exe" -Command "…"` or `bash -lc '…'`. The script is the one
 * word after the flag, quoted pieces joined ('a'"b" is ab), in the wrapper's dialect. With anything
 * after it, an unclosed quote, $'…', $"…", a backslash-newline in double quotes, or (bash) $( … )
 * or a backtick in double quotes, the command stays whole (dialect null), itself unclassified.
 */
function unwrapShell(command: string): { script: string; dialect: Dialect | null } {
  const pwsh =
    /^\s*(?:"[^"]*?(?:pwsh|powershell)(?:\.exe)?"|(?:\S*[\\/])?(?:pwsh|powershell)(?:\.exe)?)(?:\s+-(?:NoProfile|NoLogo|NonInteractive))*\s+-(?:Command|c)\s+([\s\S]+)$/i.exec(
      command,
    );
  const wrapped = pwsh ?? /^\s*(?:\S*\/)?(?:bash|zsh|sh)\s+-l?c\s+([\s\S]+)$/.exec(command);
  const kept = { script: command, dialect: null };
  const inner = wrapped?.[1]?.trim();
  if (inner === undefined) return kept;
  let script = "";
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;
    const next = inner[i + 1];
    if (quote === "'") {
      if (char === "'") quote = null;
      else script += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && next === "\n") return kept;
      // A pwsh wrapper's double quotes are an argument's, as Codex reports them; no shell runs it.
      else if (!pwsh && (char === "`" || (char === "$" && next === "("))) return kept;
      else if (char === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        script += next;
        i++;
      } else script += char;
    } else if (char === "$" && (next === "'" || next === '"')) return kept;
    else if (char === "'" || char === '"') quote = char;
    // The word ends here, and more follows it.
    else if (/[\s;&|<>()]/.test(char)) return kept;
    else if (char === "\\" && next !== undefined) {
      script += next;
      i++;
    } else script += char;
  }
  return quote === null ? { script, dialect: pwsh ? "powershell" : "posix" } : kept;
}

/**
 * Drops heredoc (bash) and here-string (PowerShell) bodies, data ending at a line that is exactly
 * the delimiter. Null (not followed) when a body never ends, a here-string's closing line holds
 * more than its delimiter, or the shell runs something in a body it expands: $( … ) or ` with an
 * unquoted heredoc delimiter, or $( … ), $var.method( or ` in an @"…"@ here-string.
 */
function withoutBodies(script: string, dialect: Dialect): string | null {
  const kept: string[] = [];
  // For each open body, what a line is to it: more of the body, its end, or a line not followed.
  const waiting: Array<(line: string) => "body" | "end" | "unmodelled"> = [];
  for (const line of script.split(/\r?\n/)) {
    if (waiting.length > 0) {
      const found = waiting[0]!(line);
      if (found === "unmodelled") return null;
      if (found === "end") waiting.shift();
      continue;
    }
    const hereString = dialect === "powershell" ? /@(['"])\s*$/.exec(line) : null;
    if (hereString) {
      kept.push(line.slice(0, hereString.index) + "''");
      const closer = `${hereString[1]}@`;
      const runs = hereString[1] === '"' ? /\$\(|`|\$[\w:]+\.\w+\(/ : null;
      waiting.push((next) =>
        next === closer
          ? "end"
          : next.startsWith(closer) || runs?.test(next) === true
            ? "unmodelled"
            : "body",
      );
      continue;
    }
    kept.push(line);
    if (dialect === "posix")
      for (const match of line.matchAll(/(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1/g)) {
        // With its delimiter unquoted, bash expands the body.
        const runs = match[1] === "" ? /\$\(|`/ : null;
        waiting.push((next) =>
          next === match[2] ? "end" : runs?.test(next) === true ? "unmodelled" : "body",
        );
      }
  }
  return waiting.length > 0 ? null : kept.join("\n");
}

/**
 * Splits a script into simple commands, quoting and escaping as the dialect does, and notes
 * redirections. Composite: a join other than && or a trailing &, so the exit status is not every
 * command's. Unmodelled: a construct the tokenizer does not follow exactly as the shell does (the
 * list is in CLASSIFIER).
 */
function segments(
  script: string,
  dialect: Dialect,
): { list: Segment[]; composite: boolean; unmodelled: boolean } {
  const posix = dialect === "posix";
  const fresh = (): Segment => ({ words: [], bare: [], writesTo: [], heredoc: false });
  const all: Segment[] = [];
  let segment = fresh();
  let word: string | null = null;
  let bare = true;
  let quote: string | null = null;
  let pending: "write" | "skip" | null = null;
  let unmodelled = false;
  // The separators since the last command.
  let joins: string[] = [];
  let composite = false;
  const endWord = () => {
    if (word === null) return;
    if (pending === "write") segment.writesTo.push(word);
    else if (pending === null) {
      segment.words.push(word);
      segment.bare.push(bare);
    }
    pending = null;
    word = null;
    bare = true;
  };
  const endSegment = (join?: string) => {
    endWord();
    if (segment.words.length > 0 || segment.writesTo.length > 0) {
      if (all.length > 0 && joins.some((value) => value !== "&&")) composite = true;
      all.push(segment);
      joins = [];
    }
    if (join !== undefined) joins.push(join);
    segment = fresh();
    pending = null;
  };
  for (let i = 0; i < script.length; i++) {
    const char = script[i]!;
    const next = script[i + 1];
    if (quote !== null) {
      if (char === quote) {
        if (!posix && next === quote) unmodelled = true;
        quote = null;
      } else if (char === "<" && next === "<") unmodelled = true;
      else if (quote === '"' && (char === "`" || (char === "$" && next === "("))) unmodelled = true;
      else if (
        posix &&
        quote === '"' &&
        char === "\\" &&
        next !== undefined &&
        '"\\$`\n'.includes(next)
      ) {
        if (next === "\n") unmodelled = true;
        else word += next;
        i++;
      } else word += char;
    } else if (char === "$" && (next === "'" || next === '"' || next === "(")) unmodelled = true;
    else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
      bare = false;
    } else if (char === " " || char === "\t") endWord();
    else if (char === "#" && word === null) unmodelled = true;
    else if (posix && char === "\\") {
      // \x is x; a backslash-newline joins the lines. \<< is no heredoc: the lines after it run.
      if (next === undefined || (next === "<" && script[i + 2] === "<")) unmodelled = true;
      else if (next !== "\n") {
        word = (word ?? "") + next;
        bare = false;
      }
      i++;
    } else if (char === "&" && next === ">") continue;
    else if (char === ";" || char === "\n" || char === "|" || char === "&") {
      const join = (char === "&" || char === "|") && next === char ? char + char : char;
      i += join.length - 1;
      endSegment(join);
    } else if (char === ">") {
      if (word !== null && /^\d$/.test(word)) word = null;
      endWord();
      if (next === ">") i++;
      // >| writes whatever noclobber says.
      if (script[i + 1] === "|") i++;
      // >&N and >&- duplicate or close a descriptor; >& with any other word writes that file.
      const dup = /^&(\d+|-)(?=$|[\s;&|<>()])/.exec(script.slice(i + 1));
      if (dup) i += dup[0].length;
      else {
        if (script[i + 1] === "&") i++;
        pending = "write";
      }
    } else if (char === "<") {
      endWord();
      if (!posix) unmodelled = true;
      else if (next === "<") {
        const rest = script.slice(i + 2);
        if (!/^\s*(['"]?)[A-Za-z_]\w*\1(?![^\s;&|<>()])/.test(rest)) unmodelled = true;
        segment.heredoc = true;
        i++;
      }
      pending = "skip";
    } else if (char === "{" || char === "}") {
      // {} alone is a word in bash (as in find -exec … {}); any other brace is a group, a
      // function body or an expansion.
      if (!posix || (char === "{" ? next !== "}" : script[i - 1] !== "{")) unmodelled = true;
      word = (word ?? "") + char;
    } else if (char === "`" || char === "(" || char === ")") unmodelled = true;
    else word = (word ?? "") + char;
  }
  if (quote !== null) unmodelled = true;
  endSegment();
  // A trailing & leaves the last command running.
  if (joins.includes("&")) composite = true;
  return { list: all, composite, unmodelled };
}

/**
 * A path in normal form: / separators, no . or .. segments, no trailing /. A relative path
 * resolves against base. Null when it cannot be resolved offline: no base, ~ anywhere (a home
 * directory or an 8.3 short name), a variable, a drive-relative path, or .. above the root. An edit
 * tool's path is literal (no shell reads it), so $ and % in it are ordinary characters.
 */
function resolvePath(path: string, base: string | null, literal = false): string | null {
  const slashed = path.replaceAll("\\", "/");
  if (slashed === "" || (literal ? /[~`]/ : /[~$%`]/).test(slashed)) return null;
  const root = /^(\/\/|[A-Za-z]:\/|\/)/.exec(slashed)?.[0];
  if (root === undefined) {
    if (base === null || /^[A-Za-z]:/.test(slashed)) return null;
    return resolvePath(`${base.endsWith("/") ? base : `${base}/`}${slashed}`, null, literal);
  }
  const kept: string[] = [];
  for (const part of slashed.slice(root.length).split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") kept.push(part);
    else if (kept.pop() === undefined) return null;
  }
  return root + kept.join("/");
}

/** A shell word as a path. A glob may name other files, so it is not resolved. */
const shellPath = (path: string, base: string | null) =>
  /[*?[]/.test(path) ? null : resolvePath(path, base);

const pathStyle = (path: string) =>
  path.startsWith("//") ? "unc" : path.startsWith("/") ? "posix" : "drive";

/**
 * Whether a resolved path is in the workspace: the root itself or under it at a / boundary.
 * Drive-letter and UNC paths compare case-insensitively. A path of another style, or one under
 * the root only when case is ignored, is not established.
 */
function placeOf(path: string | null, root: string): Place {
  if (path === null || pathStyle(path) !== pathStyle(root)) return "edit_target_unknown";
  const under = (a: string, b: string) => a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
  const folded = under(path.toLowerCase(), root.toLowerCase());
  if (pathStyle(root) === "posix" ? under(path, root) : folded) return "inside";
  return folded ? "edit_target_unknown" : "outside";
}

/** An edit's place: every target inside, or every one outside; otherwise not established. */
function placeAll(paths: ReadonlyArray<string | null>, root: string | null): Place {
  if (root === null) return "workspace_unknown";
  const places = new Set(paths.map((path) => placeOf(path, root)));
  return places.size === 1 ? [...places][0]! : "edit_target_unknown";
}

/** The files a patch in apply_patch's format names. */
const patchTargets = (patch: string) =>
  [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((match) =>
    match[1]!.trim(),
  );

/**
 * One simple command's class. at is the directory it runs in, null when unknown. An edit
 * construct (apply_patch, or cat with a heredoc and a redirect) whose targets are not established
 * adds where they are to places.
 */
function classifySegment(
  segment: Segment,
  root: string | null,
  at: string | null,
  patch: ReadonlyArray<string>,
  places: Set<Place>,
): ShellClass {
  let start = 0;
  while (start < segment.words.length - 1 && /^[A-Za-z_]\w*=/.test(segment.words[start]!)) start++;
  const rest = segment.words.slice(start);
  const name = (rest.shift() ?? "")
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.exe$/, "");
  // An edit only when every file it writes is inside the workspace; otherwise a write.
  const editOrWrite = (paths: ReadonlyArray<string>): ShellClass => {
    const place = placeAll(
      paths.map((path) => shellPath(path, at)),
      root,
    );
    if (place === "inside") return "edit";
    if (place !== "outside") places.add(place);
    return "write";
  };
  if (name === "apply_patch") return editOrWrite(patch);
  // Only /dev/null is no file: nul, NUL and $null are written like any other path.
  const targets = segment.writesTo.filter((path) => path !== "/dev/null");
  if (targets.length > 0) return name === "cat" && segment.heredoc ? editOrWrite(targets) : "write";
  const has = (flag: RegExp) => rest.some((value) => flag.test(value));
  // A long option as getopt_long and git read it: its full name, or any prefix of it with a letter
  // after the --, before any =.
  const hasLong = (option: string) =>
    rest.some((value) => {
      const name = value.split("=")[0]!;
      return name.length > 2 && name.startsWith("--") && option.startsWith(name);
    });
  // What xargs or find -exec runs decides their class; an edit through them is a write.
  const run = (inner: string[]): ShellClass => {
    const found = classifySegment(
      { words: inner, bare: inner.map(() => true), writesTo: [], heredoc: false },
      root,
      at,
      [],
      places,
    );
    return found === "edit" ? "write" : found;
  };
  if (WRITE.has(name)) return "write";
  if (name === "xargs") {
    let start = 0;
    while (rest[start]?.startsWith("-")) start += /^-[nIdPLaEs]$/.test(rest[start]!) ? 2 : 1;
    return rest.length > start ? run(rest.slice(start)) : "neutral";
  }
  if (name === "git") {
    const args = rest[0] === "-C" ? rest.slice(2) : rest;
    const verb = args.find((value) => value !== "--no-pager") ?? "";
    if (GIT_WRITE.has(verb) || has(/^--output/) || hasLong("--output")) return "write";
    // git grep -O opens the matching files in a pager or editor: a program of its choosing.
    if (
      verb === "grep" &&
      (has(/^(-[A-Za-z]*O|--open-files-in-pager)/) || hasLong("--open-files-in-pager"))
    )
      return "unclassified";
    return GIT_READ.has(verb) && !rest.includes("-c") ? "read" : "unclassified";
  }
  if (NEUTRAL.has(name)) return "neutral";
  if (!READ.has(name)) return "unclassified";
  if (name === "cat" && segment.heredoc && rest.length === 0) return "neutral";
  if (name === "sed") {
    if (has(/^(-[a-z]*i|--in-place)/) || hasLong("--in-place")) return "write";
    // Only -n with one N or M,N p command, then files: any other script or flag may write (w, W)
    // or run (e) something.
    return rest[0] === "-n" &&
      /^\d+(,\d+)?p$/.test(rest[1] ?? "") &&
      rest.slice(2).every((value) => !value.startsWith("-"))
      ? "read"
      : "unclassified";
  }
  if (name === "find") {
    if (has(/^-(delete|fprint|fprint0|fprintf|fls)$/)) return "write";
    const runs = new Set<ShellClass>();
    for (let i = 0; i < rest.length; i++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(rest[i]!)) continue;
      const end = rest.findIndex((value, j) => j > i && (value === ";" || value === "+"));
      runs.add(run(rest.slice(i + 1, end < 0 ? rest.length : end)));
      if (end < 0) break;
      i = end;
    }
    if (runs.has("write")) return "write";
    if (runs.has("unclassified")) return "unclassified";
  }
  if (
    (name === "sort" || name === "tree") &&
    (has(/^(-[A-Za-z]*o|--output)/) || hasLong("--output"))
  )
    return "write";
  // sort --compress-program runs a program of its choosing.
  if (name === "sort" && (has(/^--compress-program/) || hasLong("--compress-program")))
    return "unclassified";
  if (name === "uniq" && rest.filter((value) => !value.startsWith("-")).length > 1) return "write";
  if (name === "diff" && (has(/^--output(=|$)/) || hasLong("--output"))) return "write";
  // file -C compiles a magic file, which it writes.
  if (name === "file" && (has(/^(-[A-Za-z]*C|--compile)/) || hasLong("--compile"))) return "write";
  // rg --pre and --pre-glob run a program on the files.
  if (name === "rg" && (has(/^--pre(-glob)?(=|$)/) || hasLong("--pre") || hasLong("--pre-glob")))
    return "unclassified";
  return "read";
}

interface ShellAnalysis {
  readonly kind: ShellClass;
  /** Whether the exit status is that of every command in it. */
  readonly confirmable: boolean;
  /** A write from an edit construct whose targets are not established: where they are. */
  readonly place?: Place;
}

/**
 * A shell command's class. dir is the directory it starts in, null when unknown. A relative target
 * is placed only after plain `cd <path>` steps in an && chain; any other directory change leaves it
 * unknown. dialect is the caller's shell; a wrapper's own decides for the script it wraps.
 */
function analyseShell(
  command: string,
  root: string | null,
  dir: string | null,
  dialect: Dialect = "posix",
): ShellAnalysis {
  const unclassified: ShellAnalysis = { kind: "unclassified", confirmable: false };
  const unwrapped = unwrapShell(command);
  const tongue = unwrapped.dialect ?? dialect;
  const script = unwrapped.script;
  // A backslash-newline in a script with a heredoc: where the body starts is not followed.
  if (tongue === "posix" && /\\\r?\n/.test(script) && script.includes("<<")) return unclassified;
  const body = withoutBodies(script, tongue);
  if (body === null) return unclassified;
  const parsed = segments(body, tongue);
  if (parsed.unmodelled) return unclassified;
  const patch = patchTargets(script);
  const found = new Set<ShellClass>();
  const places = new Set<Place>();
  let at = dir;
  for (const segment of parsed.list) {
    const first = segment.words.find((value) => !/^[A-Za-z_]\w*=/.test(value)) ?? "";
    if (UNMODELLED.has(first.toLowerCase())) return unclassified;
    if (tongue === "powershell" && segment.words.includes("--%")) return unclassified;
    if (segment.words.some((value) => DIRECTORY.has(value.toLowerCase()))) {
      const [verb, target] = segment.words;
      const plain =
        verb === "cd" &&
        segment.bare[0] === true &&
        segment.words.length === 2 &&
        segment.writesTo.length === 0 &&
        !segment.heredoc &&
        !parsed.composite &&
        target !== undefined &&
        !target.startsWith("-");
      at = plain ? shellPath(target, at) : null;
    }
    found.add(classifySegment(segment, root, at, patch, places));
  }
  const kind: ShellClass = found.has("edit")
    ? "edit"
    : found.has("write")
      ? "write"
      : found.has("unclassified")
        ? "unclassified"
        : found.has("read")
          ? "read"
          : "neutral";
  const place = kind === "write" ? [...places][0] : undefined;
  return { kind, confirmable: !parsed.composite, ...(place === undefined ? {} : { place }) };
}

/** root is the workspace; dir, the directory the command runs in, defaults to it. Bash's rules. */
export function classifyShellCommand(command: string, root?: string, dir?: string): ShellClass {
  const workspace = root === undefined ? null : resolvePath(root, null);
  return analyseShell(command, workspace, dir === undefined ? workspace : resolvePath(dir, null))
    .kind;
}

type ToolKind =
  | "read"
  | "search"
  | "list"
  | "shell_read"
  | "edit"
  | "write"
  | "unclassified"
  | "other"
  /** A tool or item the meter does not model: it may have changed anything. */
  | "unknown";

interface ToolStep {
  readonly kind: ToolKind;
  readonly name: string;
  readonly command?: string;
  /** Run through a shell, where only a confirmed success shows what the command did. */
  readonly shell?: true;
  /** A shell command whose exit status is its write's: one command or an && chain, in the foreground. */
  readonly confirmable?: boolean;
  /** An edit's targets as written, and where they are; for a shell write, where an edit
   * construct's targets are when that is not established. */
  paths?: ReadonlyArray<string>;
  place?: Place;
  /** Codex: an approval for the item was declined, and the item's own final status. */
  declined?: true;
  reported?: Outcome;
  response: string | null;
  outcome: Outcome;
}

type Step =
  | ToolStep
  /** A record that could not be read and could have held a tool call or usage. */
  | { readonly kind: "hole" }
  /** A subagent's activity: a delegated agent may have changed the workspace out of view. */
  | { readonly kind: "subagent" }
  /** Background work (a process or terminal that outlives its call) may have changed it. */
  | { readonly kind: "background" };

const isTool = (step: Step): step is ToolStep =>
  step.kind !== "hole" && step.kind !== "subagent" && step.kind !== "background";

/**
 * What the log has shown that may still act in every later turn, by kind, and whether it was
 * seen (flagged) or only possible (a record that could not be read).
 */
type Carried = Map<"subagent" | "background", boolean>;

/** Adds what may still act from earlier turns to the start of a turn. */
function carry(turn: Turn, carried: Carried) {
  for (const [kind, seen] of carried) {
    turn.steps.push({ kind });
    if (seen) turn.flags.add(kind === "subagent" ? "subagent_activity" : "background_activity");
  }
}

interface ResponseUsage {
  readonly key: string;
  input: InputTokens | null;
  /** Why the input is null. */
  reason: string | null;
}

interface Turn {
  readonly message: string | null;
  readonly steps: Step[];
  /** Tool steps by call id, for outcomes that arrive later. */
  readonly tools: Map<string, ToolStep>;
  readonly responses: ResponseUsage[];
  readonly seen: Set<string>;
  readonly flags: Set<string>;
  readonly reasons: Set<string>;
  readonly results: Array<InputTokens | null>;
  completed: boolean;
  open: boolean;
  /** Codex: model output since the last counted usage update. */
  pending: boolean;
  /**
   * Which run is the turn's own is not known. Claude: a wake was possible before the turn or its
   * run began. Codex: the turn/started taken for the client's turn/start was another turn.
   */
  boundaryUnknown: boolean;
}

const newTurn = (message: string | null): Turn => ({
  message,
  steps: [],
  tools: new Map(),
  responses: [],
  seen: new Set(),
  flags: new Set(),
  reasons: new Set(),
  results: [],
  completed: false,
  open: true,
  pending: false,
  boundaryUnknown: false,
});

/**
 * What a shell call's reported outcome shows. A success is the write's own only for one command
 * or an && chain run in the foreground; otherwise it is unknown. A shell edit that failed may
 * still have written (a later command in the script can fail), so it is unknown too.
 */
function confirmed(step: ToolStep, outcome: Outcome): Outcome {
  if (step.shell !== true || outcome === "denied") return outcome;
  if (outcome === "succeeded") return step.confirmable === true ? "succeeded" : "unknown";
  return step.kind === "edit" && outcome === "failed" ? "unknown" : outcome;
}

/** Records a reported outcome. A denial stands. */
function settle(step: ToolStep, outcome: Outcome) {
  if (step.outcome === "denied") return;
  step.outcome = confirmed(step, outcome);
}

interface Frame {
  readonly direction: "in" | "out";
  readonly payload: Record<string, unknown>;
  readonly summarised: boolean;
  readonly unreadable?: true;
  /** An unreadable record the log shows the provider sent (a native record, direction incoming). */
  readonly fromProvider?: true;
}

const UNREADABLE: Frame = { direction: "in", payload: {}, summarised: true, unreadable: true };

function readFrames(lines: ReadonlyArray<string>) {
  const frames: Frame[] = [];
  const providers = new Set<Provider>();
  for (const line of lines) {
    if (line.trim() === "") continue;
    const native = /^\[[^\]]*\] (NTIVE|CANON|ORCH): /.exec(line);
    if (native && native[1] !== "NTIVE") continue;
    const parsed = record(json(native ? line.slice(native[0].length) : line));
    if (Object.keys(parsed).length === 0) {
      frames.push(UNREADABLE);
      continue;
    }
    if (native) {
      const event = record(parsed["event"]);
      const protocol = parsed["protocol"];
      if (protocol === "codex.app-server") providers.add("codex");
      else if (protocol === "claude-agent-sdk.query") providers.add("claude");
      else continue;
      if (event["stage"] === "decode_failed")
        frames.push(
          event["direction"] === "incoming" ? { ...UNREADABLE, fromProvider: true } : UNREADABLE,
        );
      if (event["stage"] !== "decoded") continue;
      const payload = record(event["payload"]);
      frames.push({
        direction: event["direction"] === "outgoing" ? "out" : "in",
        payload,
        summarised: [parsed, event, payload].some((value) => value["truncated"] === true),
      });
    } else if (parsed["type"] === "transcript_start") {
      // Other providers' transcripts are not measured.
      if (parsed["provider"] === "codex") providers.add("codex");
      if (parsed["provider"] === "claudeAgent") providers.add("claude");
    } else if (parsed["type"] === "emit_inbound" || parsed["type"] === "expect_outbound") {
      frames.push({
        direction: parsed["type"] === "emit_inbound" ? "in" : "out",
        payload: record(parsed["frame"]),
        summarised: false,
      });
    }
  }
  if (providers.size > 1) throw new Error("The input mixes providers; measure one thread's log.");
  return { frames, provider: [...providers][0] ?? null };
}

/** Text of a message given as a string or as content blocks. */
const messageText = (content: unknown): string | null =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => text(record(block)["text"]) ?? "").join("")
      : null;

function shellStep(
  command: string | undefined,
  root: string | null,
  dir: string | null,
  response: string | null,
  background = false,
  dialect: Dialect = "posix",
): ToolStep {
  const found: ShellAnalysis =
    command === undefined
      ? { kind: "unclassified", confirmable: false }
      : analyseShell(command, root, dir, dialect);
  const kind: ToolKind =
    found.kind === "read" ? "shell_read" : found.kind === "neutral" ? "other" : found.kind;
  const name =
    kind === "edit" && /\bapply_patch\b/.test(command ?? "")
      ? "apply_patch"
      : kind === "edit"
        ? "shell heredoc write"
        : "shell";
  return {
    kind,
    name,
    command: command ?? "",
    shell: true,
    confirmable: found.confirmable && !background,
    // A shell edit is one only when every file it writes is inside the workspace. A write from an
    // edit construct keeps where its targets are when that is not established.
    ...(kind === "edit"
      ? { place: "inside" as const }
      : found.place === undefined
        ? {}
        : { place: found.place }),
    response,
    outcome: "unknown",
  };
}

/**
 * MCP tools allowlisted as read-only, as server/tool: none. t3_thread_read is not one: the product
 * marks it Readonly false, since reading a child's final result marks it delivered. Every MCP
 * tool is one the meter does not model.
 */
const MCP_READ_ONLY: ReadonlySet<string> = new Set();

/**
 * Claude tools the meter models besides reads, edits, shells and subagents. They change no file
 * and start nothing: TodoWrite keeps the to-do list, WebFetch and WebSearch read the web,
 * ExitPlanMode and AskUserQuestion ask the user.
 */
const CLAUDE_OTHER = words("TodoWrite WebFetch WebSearch ExitPlanMode AskUserQuestion");

/**
 * Claude tools that, called in the foreground, finish within their call and cannot wake the
 * provider later. Any other tool may: Monitor, ScheduleWakeup and CronCreate by design,
 * SendMessage and TaskStop through a background agent, PowerShell (which can run in the
 * background), any mcp__ tool, and any tool the meter does not know.
 */
const WAKE_SAFE = words(
  "Read Glob Grep LS NotebookRead Edit Write MultiEdit NotebookEdit TodoWrite WebFetch WebSearch ExitPlanMode AskUserQuestion Bash Task Agent",
);

/** Whether a call may wake the provider: not wake-safe, in the background, or not readable. */
function wakeCapable(name: string, input: unknown): boolean {
  if (!WAKE_SAFE.has(name)) return true;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return true;
  const flag = (input as Record<string, unknown>)["run_in_background"];
  return flag !== undefined && flag !== false;
}

/** System subtypes that cannot start a run; hooks only at session start. */
const QUIET_SYSTEM = new Set([
  ...words("init status thinking_tokens commands_changed"),
  // IE-3 pilot log (CLI 2.1.334): a UI refresh hint (event ui.render); no call, usage or result.
  "ui_invalidate",
  // IE-3 pilot log: the session's title; no call, usage or result.
  "session_title_changed",
]);
/** Records the client sends that cannot start a run. */
const QUIET_OUT = words(
  "query.open prompt.offer query.set_model query.apply_flag_settings query.set_permission_mode query.rename_session query.interrupt query.close subagent.lookup permission.response",
);
/** Record types the SDK sends that, by their type, cannot start a run. */
const QUIET_IN = words("assistant user stream_event rate_limit_event permission.request");

/**
 * Whether a record shows that a wake was possible, as BASIS lists them. "queued" is told apart: a
 * turn's own prompt is queued before its run.
 */
function wakeEvidence(frame: Frame): "evidence" | "queued" | null {
  const { payload } = frame;
  const type = text(payload["type"]) ?? "";
  // A summarised prompt.offer may be a prompt, a steer or a plan restore.
  if (frame.direction === "out")
    return QUIET_OUT.has(type) && !(frame.summarised && type === "prompt.offer")
      ? null
      : "evidence";
  if (frame.unreadable) return "evidence";
  if (frame.summarised && (type === "assistant" || type === "result" || type === ""))
    return "evidence";
  if (type === "system") {
    const subtype = text(payload["subtype"]) ?? "";
    if (QUIET_SYSTEM.has(subtype)) return null;
    return /^hook_(started|response)$/.test(subtype) && payload["hook_event"] === "SessionStart"
      ? null
      : "evidence";
  }
  if (type === "result") {
    const origin = payload["origin"];
    return origin === undefined || origin === null || record(origin)["kind"] === "human"
      ? null
      : "evidence";
  }
  if (type === "command_lifecycle") {
    const state = payload["state"];
    if (state === "queued") return "queued";
    return state === "started" || state === "completed" ? null : "evidence";
  }
  return QUIET_IN.has(type) ? null : "evidence";
}

/** A record of the main agent's run: a response, a stream event or a result. */
const runRecord = (frame: Frame): boolean => {
  const type = frame.payload["type"];
  const parent = frame.payload["parent_tool_use_id"];
  return (
    type === "result" ||
    ((type === "assistant" || type === "stream_event") && (parent === undefined || parent === null))
  );
};

/**
 * A record of a run in progress: a response, a tool's result, a result, a stream event, a
 * command's lifecycle record, or a permission request or answer. Before the first prompt the log
 * shows, it shows that the log began inside a run.
 */
const runInProgress = (frame: Frame): boolean => {
  const type = text(frame.payload["type"]) ?? "";
  return frame.direction === "out"
    ? type === "permission.response"
    : /^(assistant|user|result|stream_event|command_lifecycle|permission\.request)$/.test(type);
};

/**
 * Whether a shell command may change the directory Claude's shell keeps between calls, read on its
 * tokens after quote and escape removal: a directory change as any word of a simple command, a
 * command word (after assignments, builtin or command) the tokenizer does not model, source and .
 * included (a sourced script may change directory), or tokens that cannot be followed.
 */
function mayMove(command: string, dialect: Dialect): boolean {
  const unwrapped = unwrapShell(command);
  const tongue = unwrapped.dialect ?? dialect;
  const script = unwrapped.script;
  if (tongue === "posix" && /\\\r?\n/.test(script) && script.includes("<<")) return true;
  const body = withoutBodies(script, tongue);
  if (body === null) return true;
  const parsed = segments(body, tongue);
  if (parsed.unmodelled) return true;
  return parsed.list.some((segment) => {
    const words = segment.words.map((value) => value.toLowerCase());
    let at = 0;
    while (
      at < words.length - 1 &&
      (/^[a-z_]\w*=/.test(words[at]!) || words[at] === "builtin" || words[at] === "command")
    )
      at++;
    return UNMODELLED.has(words[at] ?? "") || words.some((value) => DIRECTORY.has(value));
  });
}

function claudeTurns(frames: ReadonlyArray<Frame>): Turn[] {
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  // The session's working directory, the workspace root.
  let root: string | null = null;
  // The current turn's prompts (its message and the steers and restores merged into it), whether
  // its last record is a result, whether its end is unknown, and whether its run has begun.
  let prompts = 0;
  let afterResult = false;
  let endUnknown = false;
  let runBegun = false;
  // Seen so far in the log: a possible wake; an agent or background work that may still act in
  // any later turn; a shell call that may have changed directory (Claude keeps the shell's
  // directory between calls) and added working directories, after which a relative path's base
  // is unknown.
  let wakePossible = false;
  const carried: Carried = new Map();
  let moved = false;
  let added = false;
  // A run's record before the first prompt the log shows: the log began inside a run, whose
  // result may still come.
  let midRun = false;
  let midRunResultOwed = false;
  // Calls whose permission request the product answered with a denial: they never ran.
  const deniedRequests = new Set<string>();
  // A log whose first record is a prompt did not begin at a session start either: the product
  // logs query.open before a session's first prompt, so a run may already be in progress.
  const opening = frames[0];
  const startsAtPrompt = opening?.direction === "out" && opening.payload["type"] === "prompt.offer";
  const input = (usage: unknown): InputTokens | null => {
    const fields = record(usage);
    const uncached = count(fields["input_tokens"]);
    const cacheRead = count(fields["cache_read_input_tokens"]);
    const cacheWrite = count(fields["cache_creation_input_tokens"]);
    return uncached === undefined || cacheRead === undefined || cacheWrite === undefined
      ? null
      : { total: uncached + cacheRead + cacheWrite, uncached, cacheRead, cacheWrite };
  };
  for (const frame of frames) {
    const { payload } = frame;
    const type = payload["type"];
    // The turn is judged on what came before this record; its calls on the bases before it.
    const couldWake = wakePossible;
    const evidence = wakeEvidence(frame);
    if (evidence !== null) wakePossible = true;
    if (turns.length === 0 && runInProgress(frame)) {
      midRun = true;
      midRunResultOwed = true;
    }
    // A user-side record that cannot be read (a summarised prompt.offer, or an unreadable record
    // not known to be the provider's) may be a prompt, steer or plan restore: the turn it falls
    // in cannot be bounded.
    const userSide =
      (frame.direction === "out" &&
        frame.summarised &&
        (type === "prompt.offer" || type === undefined)) ||
      (frame.unreadable === true && frame.fromProvider !== true);
    if (userSide && turn?.open === true) turn.boundaryUnknown = true;
    // Per call: whether a shell call before it, in this record or an earlier one, may have
    // changed directory. Claude resolves a relative path, a file tool's too, against that one.
    const movedBefore = new Map<string, boolean>();
    if (type === "assistant" && !frame.summarised) {
      // Every call in the log counts here, a subagent's and an ignored run's included.
      for (const raw of list(record(payload["message"])["content"])) {
        const block = record(raw);
        if (block["type"] !== "tool_use") continue;
        const name = text(block["name"]) ?? "";
        const args = record(block["input"]);
        const background = args["run_in_background"];
        movedBefore.set(text(block["id"]) ?? "", moved);
        if (wakeCapable(name, block["input"])) wakePossible = true;
        if (/^(Bash|PowerShell|Monitor)$/.test(name)) {
          const command = text(args["command"]);
          const dialect = name === "PowerShell" ? "powershell" : "posix";
          if (command === undefined || mayMove(command, dialect)) moved = true;
        }
        // A foreground Agent call can outlive its call too (claude_subagent_resume_after_restart).
        if (name === "Agent" || name === "Task") carried.set("subagent", true);
        if (name === "Monitor" || (background !== undefined && background !== false))
          carried.set("background", true);
      }
      if (payload["parent_tool_use_id"] !== undefined && payload["parent_tool_use_id"] !== null)
        carried.set("subagent", true);
    }
    if (frame.direction === "out") {
      // The product's denial of a call's permission request: the call never ran.
      if (type === "permission.response") {
        const answer = record(payload["result"]);
        const id = text(answer["toolUseID"]);
        if (answer["behavior"] === "deny" && id !== undefined) deniedRequests.add(id);
      }
      if (type === "query.open") {
        if (turn) turn.open = false;
        const options = record(payload["options"]);
        const dirs = options["additionalDirectories"];
        if (
          (dirs !== undefined && !(Array.isArray(dirs) && dirs.length === 0)) ||
          options["hasExtraArgs"] === true
        )
          added = true;
      }
      if (type !== "prompt.offer") continue;
      const message = messageText(record(record(payload["message"])["message"])["content"]);
      if (message?.trimStart().startsWith("/add-dir") === true) added = true;
      const restore = message?.startsWith(RESTORE_LEAD) === true;
      if (turn && turn.open && (restore || turn.results.length === 0)) {
        turn.flags.add(restore ? "plan_restore_sent" : "steered");
        prompts += 1;
      } else {
        turn = newTurn(frame.summarised ? null : message);
        turns.push(turn);
        prompts = 1;
        afterResult = false;
        endUnknown = false;
        runBegun = false;
        // After a possible wake, which run is this turn's own cannot be told; nor in the first
        // turn of a log that began inside a run.
        turn.boundaryUnknown = wakePossible || (turns.length === 1 && (midRun || startsAtPrompt));
        // An agent or background work started earlier may still be changing the workspace.
        carry(turn, carried);
      }
      continue;
    }
    if (type === "system" && payload["subtype"] === "init") {
      const cwd = text(payload["cwd"]);
      if (cwd !== undefined) root = resolvePath(cwd, null);
    }
    // The result of the run the log began inside: the turn it is credited to is not bounded.
    if (type === "result" && midRunResultOwed) {
      midRunResultOwed = false;
      if (turn) turn.boundaryUnknown = true;
    }
    if (!turn) continue;
    // Wake evidence after the turn's prompt and before its run: the first run may be the wake's.
    const run = !frame.unreadable && runRecord(frame);
    if (evidence === "evidence" && !runBegun && !run) turn.boundaryUnknown = true;
    // A record that cannot be read may be a run's.
    const mayRun = run || frame.unreadable === true;
    if (mayRun) runBegun = true;
    // A turn has at most one run per prompt: a steer or restore can be answered after a result.
    // With a result for each prompt it is over. A run after a result while one is owed is the
    // steer's only when nothing before it could have woken the provider; else its end is unknown.
    if (afterResult && mayRun && !endUnknown && turn.results.length < prompts) {
      afterResult = false;
      if (couldWake) {
        endUnknown = true;
        turn.completed = false;
        turn.reasons.add("turn_end_unknown");
      }
    }
    if (endUnknown || turn.results.length >= prompts) {
      if (type === "assistant" || type === "result") turn.flags.add("later_activity_ignored");
      continue;
    }
    // A subagent's own records: what it did is not fully visible here.
    if (payload["parent_tool_use_id"] !== undefined && payload["parent_tool_use_id"] !== null) {
      turn.flags.add("subagent_activity");
      turn.steps.push({ kind: "subagent" });
      continue;
    }
    if (frame.summarised) {
      // It may be a response that began a run: the turn is not completed until a later result.
      if (type === "assistant" || type === undefined) {
        turn.steps.push({ kind: "hole" });
        turn.completed = false;
      }
      if (type === "result") {
        // Its subtype and usage may be lost with it, so completion is unknown.
        turn.results.push(null);
        turn.completed = false;
        turn.reasons.add("result_unreadable");
        afterResult = true;
      }
      continue;
    }
    if (type === "result") {
      // A result that is not the user's prompt's ends a run that is not this turn's own.
      if (evidence === "evidence") turn.boundaryUnknown = true;
      turn.results.push(input(payload["usage"]));
      turn.completed = payload["subtype"] === "success";
      afterResult = true;
      // The SDK lists the tool calls the permission check refused.
      for (const denial of list(payload["permission_denials"])) {
        const step = turn.tools.get(text(record(denial)["tool_use_id"]) ?? "");
        if (step) step.outcome = "denied";
      }
      continue;
    }
    if (type === "user") {
      // The kind the SDK gives a call it did not run to its end, by call id.
      const kinds = new Map<string, string>();
      for (const raw of list(payload["tool_result_meta"])) {
        const meta = record(raw);
        const kind = text(meta["non_execution_kind"]);
        if (kind !== undefined) kinds.set(text(meta["id"]) ?? "", kind);
      }
      // The record's tool_use_result: stopped after it began, or moved to the background.
      const ran = record(payload["tool_use_result"]);
      const stopped = ran["interrupted"] === true || typeof ran["backgroundTaskId"] === "string";
      // is_error marks a call that failed or was refused. Refused before it ran (as in
      // tool_call_denied_write): a permission rule, the decline text, or user-rejected once the
      // product denied its permission request. Stopped after it began (other kinds, user-rejected
      // alone as a Stop gives a running call) or moved to the background: unknown. Else, failed.
      for (const raw of list(record(payload["message"])["content"])) {
        const block = record(raw);
        const id = text(block["tool_use_id"]) ?? "";
        const step = turn.tools.get(id);
        if (block["type"] !== "tool_result" || !step) continue;
        const kind = kinds.get(id);
        const content = messageText(block["content"]);
        const refused =
          kind === "permission-rule" ||
          (kind === "user-rejected" && deniedRequests.has(id)) ||
          (kind === undefined && content === "User declined tool execution.");
        const unknown =
          stopped ||
          (kind !== undefined && !refused) ||
          content?.startsWith("Command running in background with ID:") === true;
        settle(
          step,
          unknown
            ? "unknown"
            : block["is_error"] !== true
              ? "succeeded"
              : refused
                ? "denied"
                : "failed",
        );
      }
      continue;
    }
    if (type !== "assistant") continue;
    const message = record(payload["message"]);
    if (message["model"] === "<synthetic>") continue;
    turn.completed = false;
    const key = text(message["id"]) ?? "";
    const usage = input(message["usage"]);
    const known = turn.responses.find((response) => response.key === key);
    if (!known)
      turn.responses.push({
        key,
        input: usage,
        reason: usage === null ? "response_usage_missing" : null,
      });
    else if (known.input?.total !== usage?.total) {
      known.input = null;
      known.reason = "inconsistent_response_usage";
    }
    for (const raw of list(message["content"])) {
      const block = record(raw);
      const id = text(block["id"]) ?? "";
      if (block["type"] !== "tool_use" || turn.seen.has(id)) continue;
      turn.seen.add(id);
      const name = text(block["name"]) ?? "unknown";
      const args = record(block["input"]);
      const base = added || (movedBefore.get(id) ?? moved) ? null : root;
      let step: ToolStep;
      // Monitor runs its command in a background shell, like Bash with run_in_background.
      if (name === "Bash" || name === "PowerShell" || name === "Monitor") {
        const background = args["run_in_background"];
        step = shellStep(
          text(args["command"]),
          root,
          base,
          key,
          name === "Monitor" || (background !== undefined && background !== false),
          name === "PowerShell" ? "powershell" : "posix",
        );
      } else {
        const delegated = name === "Agent" || name === "Task";
        if (delegated) {
          turn.flags.add("subagent_activity");
          turn.steps.push({ kind: "subagent" });
        }
        const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
        const kind: ToolKind = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)
          ? "edit"
          : /^(Read|NotebookRead)$/.test(name)
            ? "read"
            : name === "Grep"
              ? "search"
              : name === "Glob" || name === "LS"
                ? "list"
                : delegated ||
                    CLAUDE_OTHER.has(name) ||
                    (mcp !== null && MCP_READ_ONLY.has(`${mcp[1]}/${mcp[2]}`))
                  ? "other"
                  : "unknown";
        step = { kind, name, response: key, outcome: "unknown" };
        if (kind === "edit") {
          // A relative path resolves against the workspace, unless the directory may have moved.
          const target = text(args[name === "NotebookEdit" ? "notebook_path" : "file_path"]);
          step.paths = target === undefined ? [] : [target];
          step.place = placeAll(
            [target === undefined ? null : resolvePath(target, base, true)],
            root,
          );
        }
      }
      turn.steps.push(step);
      turn.tools.set(id, step);
    }
  }
  return turns;
}

/** Codex items that are no tool call: the prompt's echo and the model's own output. */
const NOT_TOOLS = words("userMessage agentMessage reasoning plan");
/** Model output that is not a tool call; a usage update follows the response that made it. */
const MODEL_OUTPUT = words("agentMessage reasoning plan");

/** A file change's paths and move targets, or the files an apply_patch call's patch names. */
const codexTargets = (item: Record<string, unknown>): string[] =>
  item["type"] === "fileChange"
    ? list(item["changes"]).flatMap((raw) => {
        const change = record(raw);
        return [text(change["path"]), text(record(change["kind"])["move_path"])].filter(
          (path): path is string => path !== undefined,
        );
      })
    : patchTargets(text(item["input"]) ?? "");

/** Places an edit item by the targets it lists; a later record that lists none keeps them. */
function retarget(step: ToolStep, item: Record<string, unknown>, root: string | null) {
  const paths = codexTargets(item);
  if (paths.length === 0 && step.paths !== undefined) return;
  step.paths = paths;
  // A file change's paths are literal: no shell reads them.
  const literal = item["type"] === "fileChange";
  step.place = placeAll(
    paths.map((path) => resolvePath(path, root, literal)),
    root,
  );
}

/** An MCP call's server/tool. */
const mcpTool = (item: Record<string, unknown>) => `${text(item["server"])}/${text(item["tool"])}`;

/** A dynamic tool from an MCP server, one with a namespace: its namespace/tool, else undefined. */
const serverTool = (item: Record<string, unknown>) => {
  const namespace = text(item["namespace"]);
  return namespace === undefined || namespace === ""
    ? undefined
    : `${namespace}/${text(item["tool"])}`;
};

/**
 * An item that may start or reach an agent whose records are not in this log: a collab or
 * subagent item, an MCP call or a dynamic tool from an MCP server that is not allowlisted, or any
 * other dynamic tool but apply_patch.
 */
const reachesAgent = (item: Record<string, unknown>) =>
  item["type"] === "collabAgentToolCall" ||
  item["type"] === "subAgentActivity" ||
  (item["type"] === "mcpToolCall" && !MCP_READ_ONLY.has(mcpTool(item))) ||
  (item["type"] === "dynamicToolCall" &&
    (serverTool(item) === undefined
      ? item["tool"] !== "apply_patch"
      : !MCP_READ_ONLY.has(serverTool(item)!)));

/**
 * A Codex item's step. The items the meter models: commands, file changes and apply_patch dynamic
 * tool calls, collab and subagent items (M4), web searches (read-only, as in web_search) and the
 * read-only MCP allowlist (empty), which judges an MCP call or a dynamic tool from an MCP server
 * before its name. Any other item is one the meter does not model.
 */
function codexStep(
  item: Record<string, unknown>,
  root: string | null,
  turn: Turn,
): ToolStep | null {
  const type = text(item["type"]) ?? "unknown";
  if (NOT_TOOLS.has(type)) return null;
  if (type === "commandExecution") {
    // The command's own directory resolves its relative targets; it is not the workspace.
    const cwd = text(item["cwd"]);
    const dir = cwd === undefined ? root : resolvePath(cwd, root);
    return shellStep(text(item["command"]), root, dir, null);
  }
  // A tool merely named apply_patch on an MCP server is no edit.
  const server = type === "mcpToolCall" ? mcpTool(item) : serverTool(item);
  if (server !== undefined && (type === "mcpToolCall" || type === "dynamicToolCall"))
    return {
      kind: MCP_READ_ONLY.has(server) ? "other" : "unknown",
      name: `${type === "mcpToolCall" ? "mcp" : "dynamic"}:${server}`,
      response: null,
      outcome: "unknown",
    };
  if (type === "fileChange" || (type === "dynamicToolCall" && item["tool"] === "apply_patch")) {
    const step: ToolStep = {
      kind: "edit",
      name: type === "fileChange" ? type : "apply_patch",
      response: null,
      outcome: "unknown",
    };
    retarget(step, item, root);
    return step;
  }
  if (type === "collabAgentToolCall" || type === "subAgentActivity") {
    turn.flags.add("subagent_activity");
    turn.steps.push({ kind: "subagent" });
    return { kind: "other", name: type, response: null, outcome: "unknown" };
  }
  if (type === "webSearch")
    return { kind: "other", name: type, response: null, outcome: "unknown" };
  const name = type === "dynamicToolCall" ? `dynamic:${text(item["tool"])}` : type;
  return { kind: "unknown", name, response: null, outcome: "unknown" };
}

/**
 * A completed item's status (inProgress, completed, failed, declined). A command's success is its
 * exit status: completed without exitCode 0 is not confirmed.
 */
function codexOutcome(item: Record<string, unknown>): Outcome {
  const status = item["status"];
  const exit = item["exitCode"];
  if (status === "declined") return "denied";
  if (status === "failed" || (typeof exit === "number" && exit !== 0)) return "failed";
  if (status !== "completed") return "unknown";
  return item["type"] !== "commandExecution" || exit === 0 ? "succeeded" : "unknown";
}

/**
 * A Codex item's outcome. Its own final status wins over an approval answer; a declined item that
 * then reports completed is contradictory, so unknown. Without a final status a decline stands.
 */
function resolveCodex(step: ToolStep) {
  const reported = step.reported;
  if (reported === undefined) step.outcome = step.declined === true ? "denied" : "unknown";
  else if (step.declined === true && reported === "succeeded") step.outcome = "unknown";
  else step.outcome = confirmed(step, reported);
}

const APPROVAL = /^item\/(fileChange|commandExecution)\/requestApproval$/;
const THREAD_REQUEST = /^thread\/(start|resume|fork)$/;
const THREAD_RECORD = /^(turn\/started|item\/started|item\/completed)$/;
/** Methods that change a thread's history: after one, its usage baseline is unknown. */
const HISTORY = words(
  "thread/revert thread/rollback thread/reverted thread/compact/start thread/compacted thread/inject_items",
);
/**
 * The methods the meter models, as the recorded fixtures show them (and the terminal interaction
 * notification, which shows background work). After any other, the thread's baseline is unknown.
 */
const CODEX_IN = new Set([
  ...words(
    "account/rateLimits/updated account/updated configWarning deprecationNotice warning item/agentMessage/delta item/commandExecution/outputDelta item/commandExecution/requestApproval item/commandExecution/terminalInteraction item/fileChange/requestApproval item/plan/delta item/reasoning/summaryPartAdded item/reasoning/summaryTextDelta item/started item/completed item/tool/requestUserInput mcpServer/startupStatus/updated model/rerouted remoteControl/status/changed serverRequest/resolved thread/goal/cleared thread/name/updated thread/settings/updated thread/started thread/status/changed thread/tokenUsage/updated turn/completed turn/plan/updated turn/started",
  ),
  // IE-3 pilot log (CLI 0.172.0): a turn's moderation metadata; no item, usage or history change.
  "turn/moderationMetadata",
]);
const CODEX_OUT = new Set([
  ...words(
    "initialize initialized config/read thread/name/set thread/read thread/turns/list turn/interrupt thread/backgroundTerminals/terminate thread/fork thread/resume thread/start turn/start turn/steer",
  ),
  // IE-3 pilot log: the client's read-only listing of MCP server status; no history change.
  "mcpServerStatus/list",
  // IE-3 pilot log: the client's read-only listing of apps; no history change.
  "app/list",
]);

/** A thread's last usage update: its totals and its own last counts. */
interface ThreadUsage {
  readonly input: number;
  readonly cached: number | undefined;
  readonly last: number | undefined;
  readonly lastCached: number | undefined;
}

function codexTurns(frames: ReadonlyArray<Frame>): Turn[] {
  const turns: Turn[] = [];
  const byId = new Map<string, Turn>();
  // The client's turn/starts not yet begun; ambiguous when its request id was pending twice.
  const starts: Array<{
    id: unknown;
    thread: unknown;
    message: string | null;
    cwd?: string;
    ambiguous?: true;
  }> = [];
  // Client turn/starts that a turn/started was taken for before their answer, by request id: the
  // turn taken.
  const unanswered = new Map<unknown, string>();
  // A thread's last usage update, or "gap" after an update that could not be read.
  const totals = new Map<unknown, ThreadUsage | "gap">();
  // Threads whose usage baseline is unknown, and whether every thread's is (after a record that
  // cannot be read). There is no re-anchoring.
  const lost = new Set<unknown>();
  let allLost = false;
  const loseBaseline = (thread: unknown) => {
    if (typeof thread === "string") lost.add(thread);
    else allLost = true;
  };
  // Each turn's workspace root, null when it is not established.
  const roots = new Map<Turn, string | null>();
  // Thread requests by request id with the cwd they asked for, and per thread that cwd and the
  // cwd the server reported.
  const asked = new Map<unknown, string | undefined>();
  const threads = new Map<string, { asked: string | undefined; cwd: string | null }>();
  // The threads this client runs turns on. Another thread's turns and items are a subagent's.
  const ours = new Set<string>();
  // Approval requests of this app-server session by request id, and the items whose approval
  // was declined.
  const approvals = new Map<unknown, { turn: Turn | undefined; itemId: string }>();
  const declined = new Set<string>();
  let latest: Turn | undefined;
  // What may still act in every later turn, and the commands whose item has not completed.
  const carried: Carried = new Map();
  const running = new Set<ToolStep>();
  // A record that could not be read may have been a call that reaches an agent.
  const maybeAgent = () => {
    if (!carried.has("subagent")) carried.set("subagent", false);
  };
  // Background work: a process or terminal that outlives its item.
  const background = () => {
    carried.set("background", true);
    if (latest?.open === true) {
      latest.flags.add("background_activity");
      latest.steps.push({ kind: "background" });
    }
  };
  // An absolute turn cwd is the root. Otherwise the server's cwd for the thread, when the turn
  // asked for the cwd the thread was started with (the recorded fixtures send a placeholder).
  const rootOf = (start: { thread: unknown; cwd?: string }): string | null => {
    if (start.cwd === undefined) return null;
    const absolute = resolvePath(start.cwd, null);
    if (absolute !== null) return absolute;
    const thread = typeof start.thread === "string" ? threads.get(start.thread) : undefined;
    return thread !== undefined && thread.asked === start.cwd ? thread.cwd : null;
  };
  const begin = (turnId: string, at: number) => {
    const [start] = starts.splice(at, 1);
    const turn = newTurn(start!.message);
    // Which of two pending turn/starts with one request id an answer or turn/started is for is
    // not established.
    if (start!.ambiguous === true) turn.boundaryUnknown = true;
    byId.set(turnId, turn);
    roots.set(turn, rootOf(start!));
    turns.push(turn);
    latest = turn;
    // A command whose item never completed may still be running.
    if (running.size > 0) carried.set("background", true);
    // An agent or background work started earlier may still be changing the workspace.
    carry(turn, carried);
  };
  // A turn the client did not start in this log: one Codex started itself (a /goal continuation)
  // or one whose turn/start is not in the log. It is not reported, but its records count toward
  // the thread-wide rules like any turn's.
  const adopt = (turnId: string) => {
    const turn = newTurn(null);
    byId.set(turnId, turn);
    roots.set(turn, null);
    latest = turn;
    // A command whose item never completed may still be running.
    if (running.size > 0) carried.set("background", true);
  };
  const respond = (turn: Turn, input: InputTokens | null, reason: string | null) => {
    const key = `response-${turn.responses.length + 1}`;
    turn.responses.push({ key, input, reason });
    turn.pending = false;
    // A response's usage follows the items it produced.
    for (const step of turn.steps) if (isTool(step) && step.response === null) step.response = key;
  };
  for (const frame of frames) {
    const { payload } = frame;
    const method = text(payload["method"]);
    const params = record(payload["params"]);
    if (frame.unreadable) {
      // It could have held a tool call, a history change or the usage of a response.
      allLost = true;
      maybeAgent();
      if (latest && !latest.completed) {
        latest.steps.push({ kind: "hole" });
        respond(latest, null, "usage_unreadable");
      }
      continue;
    }
    if (frame.direction === "out") {
      if (method !== undefined && (HISTORY.has(method) || !CODEX_OUT.has(method)))
        loseBaseline(params["threadId"]);
      if (method === "thread/backgroundTerminals/terminate") background();
      // A new app-server session: request ids start again, and no request of the old one is
      // answered in it, an unanswered turn/start included.
      if (method === "initialize") {
        approvals.clear();
        declined.clear();
        asked.clear();
        unanswered.clear();
        starts.splice(0);
      }
      if (method !== undefined && THREAD_REQUEST.test(method))
        asked.set(payload["id"], text(params["cwd"]));
      if (method === "turn/start") {
        const threadId = text(params["threadId"]);
        if (threadId !== undefined) ours.add(threadId);
        // A request id still pending shows an app-server session the log does not show starting
        // (ids start again in each). The earlier request is never paired with a later answer: one
        // a turn/started was taken for keeps its turn; one not yet begun is dropped, and with two
        // pending, which one an answer or turn/started is for is not established.
        unanswered.delete(payload["id"]);
        const pending = starts.findIndex((start) => start.id === payload["id"]);
        if (pending >= 0) starts.splice(pending, 1);
        starts.push({
          id: payload["id"],
          thread: params["threadId"],
          message: frame.summarised ? null : messageText(params["input"]),
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
          ...(pending >= 0 ? { ambiguous: true as const } : {}),
        });
      }
      if (method === "turn/steer" && latest) {
        const message = messageText(params["input"]);
        latest.flags.add(message?.startsWith(RESTORE_LEAD) ? "plan_restore_sent" : "steered");
      }
      // The answer to an approval request, used once: decline and cancel refuse the item while
      // its turn runs.
      const request = method === undefined ? approvals.get(payload["id"]) : undefined;
      if (request) {
        approvals.delete(payload["id"]);
        const answer = record(payload["result"])["decision"];
        if ((answer === "decline" || answer === "cancel") && request.turn?.open !== false) {
          declined.add(request.itemId);
          const step = request.turn?.tools.get(request.itemId);
          if (step) {
            step.declined = true;
            resolveCodex(step);
          }
        }
      }
      continue;
    }
    if (method !== undefined && (HISTORY.has(method) || !CODEX_IN.has(method)))
      loseBaseline(params["threadId"]);
    if (method === "item/commandExecution/terminalInteraction") {
      background();
      continue;
    }
    const result = record(payload["result"]);
    const thread = text(record(result["thread"])["id"]);
    if (method === undefined && thread !== undefined && asked.has(payload["id"])) {
      // The answer to a thread request names the cwd the server uses for the thread.
      const cwd = text(result["cwd"]) ?? text(record(result["thread"])["cwd"]);
      threads.set(thread, {
        asked: asked.get(payload["id"]),
        cwd: cwd === undefined ? null : resolvePath(cwd, null),
      });
      asked.delete(payload["id"]);
      ours.add(thread);
      continue;
    }
    const answered = text(record(result["turn"])["id"]);
    // An answer to one of the client's requests, by its id; an error answer did nothing.
    const answerTo = method === undefined ? payload["id"] : undefined;
    const refused =
      answerTo !== undefined && payload["error"] !== undefined && payload["error"] !== null;
    // A turn/start that a turn/started was taken for: unless its answer names that turn, the turn
    // taken was another (one Codex started itself), so which turn is the client's is not known.
    const taken = answerTo === undefined ? undefined : unanswered.get(answerTo);
    if (taken !== undefined && (answered !== undefined || refused)) {
      unanswered.delete(answerTo);
      const other = answered === taken ? undefined : byId.get(taken);
      if (other) other.boundaryUnknown = true;
      continue;
    }
    if (refused) {
      // A turn/start answered with an error started no turn, so no later turn/started is its own.
      const at = starts.findIndex((start) => start.id === answerTo);
      if (at >= 0) starts.splice(at, 1);
      continue;
    }
    if (answered !== undefined && !byId.has(answered)) {
      const at = starts.findIndex((start) => start.id === payload["id"]);
      if (at >= 0) begin(answered, at);
      continue;
    }
    if (method === "thread/started") {
      const started = record(params["thread"]);
      const id = text(started["id"]);
      const cwd = text(started["cwd"]);
      if (id !== undefined && cwd !== undefined) {
        const known = threads.get(id);
        if (known === undefined) threads.set(id, { asked: undefined, cwd: resolvePath(cwd, null) });
        else if (known.cwd === null) known.cwd = resolvePath(cwd, null);
      }
      continue;
    }
    const recordThread = text(params["threadId"]);
    if (
      method !== undefined &&
      THREAD_RECORD.test(method) &&
      recordThread !== undefined &&
      ours.size > 0 &&
      !ours.has(recordThread)
    ) {
      // A subagent's thread: what it changes is not part of this turn's record, and the log does
      // not show when it stops.
      carried.set("subagent", true);
      if (latest?.open === true) {
        latest.flags.add("subagent_activity");
        latest.steps.push({ kind: "subagent" });
      }
      continue;
    }
    if (method === "turn/started") {
      const turnId = text(record(params["turn"])["id"]) ?? "";
      if (byId.has(turnId)) continue;
      // Before its answer, a turn/started is taken for the client's turn/start waiting on its
      // thread; with none waiting, it is a turn the client did not start in this log.
      const at = starts.findIndex((start) => start.thread === params["threadId"]);
      if (at >= 0) {
        unanswered.set(starts[at]!.id, turnId);
        begin(turnId, at);
      } else adopt(turnId);
      continue;
    }
    const turnId = text(params["turnId"]) ?? text(record(params["turn"])["id"]);
    // An item of a turn the log never shows starting (a log that begins mid-thread), with no
    // turn/start waiting on its thread: the turn is not reported, but its items count toward the
    // thread-wide rules like any turn's. A turn still open keeps receiving the thread's records.
    if (
      turnId !== undefined &&
      !byId.has(turnId) &&
      (method === "item/started" || method === "item/completed") &&
      !starts.some((start) => start.thread === params["threadId"])
    ) {
      const current = latest?.open === true ? latest : undefined;
      adopt(turnId);
      if (current) latest = current;
    }
    const turn = turnId === undefined ? undefined : byId.get(turnId);
    if (method !== undefined && APPROVAL.test(method)) {
      // A request replaces any earlier one with its id; one whose item is unreadable is dropped.
      const itemId = text(params["itemId"]);
      if (itemId === undefined) approvals.delete(payload["id"]);
      else approvals.set(payload["id"], { turn, itemId });
      continue;
    }
    if (method === "thread/tokenUsage/updated") {
      const usageThread = params["threadId"];
      const before = totals.get(usageThread);
      // As in the ledger, a late update for a finished turn does not count toward it.
      const counted = turn?.open === true ? turn : undefined;
      // After a history change, an unmodelled method or a falling total, growth has no known
      // baseline: every later response of the thread is MISSING.
      if (allLost || lost.has(usageThread)) {
        if (counted) respond(counted, null, "usage_baseline_unknown");
        continue;
      }
      const usage = record(params["tokenUsage"]);
      const now = frame.summarised ? undefined : count(record(usage["total"])["inputTokens"]);
      if (now === undefined) {
        // Unread, the update may have been a response, and the next growth spans it.
        totals.set(usageThread, "gap");
        if (counted)
          respond(counted, null, frame.summarised ? "usage_unreadable" : "response_usage_missing");
        continue;
      }
      const cachedNow = count(record(usage["total"])["cachedInputTokens"]);
      const own = count(record(usage["last"])["inputTokens"]);
      const ownCached = count(record(usage["last"])["cachedInputTokens"]);
      totals.set(usageThread, { input: now, cached: cachedNow, last: own, lastCached: ownCached });
      if (before !== undefined && before !== "gap" && now < before.input) {
        loseBaseline(usageThread);
        if (counted) respond(counted, null, "usage_baseline_unknown");
        continue;
      }
      if (before !== undefined && before !== "gap" && now === before.input) {
        // The same total again is skipped as a repeat only in the shape the 0.124 server sends
        // at a turn's start (thread_fork_native_prior_turn): before any output of the turn, with
        // the same last and cached counts. Any other is a response that cannot be read.
        const replay =
          counted !== undefined &&
          counted.responses.length === 0 &&
          !counted.pending &&
          !counted.steps.some(isTool) &&
          own !== undefined &&
          own === before.last &&
          ownCached === before.lastCached &&
          cachedNow === before.cached;
        if (counted && !replay) respond(counted, null, "usage_total_mismatch");
        continue;
      }
      // A thread's first update with a last of 0 reports a total it inherited (a fork).
      if (before === undefined && own === 0) continue;
      if (!counted) continue;
      if (own === undefined) {
        respond(counted, null, "response_usage_missing");
        continue;
      }
      // Growth needs a known earlier total: none after a gap, and on a thread's first update
      // only a total equal to its last shows that the thread began in this log.
      const base = before === undefined ? (now === own ? { input: 0, cached: 0 } : "gap") : before;
      if (base === "gap") {
        respond(counted, null, "usage_after_gap");
        continue;
      }
      const grown = now - base.input;
      if (grown !== own) {
        respond(counted, null, "usage_total_mismatch");
        continue;
      }
      const cached =
        cachedNow === undefined || base.cached === undefined ? undefined : cachedNow - base.cached;
      const known = cached !== undefined && cached >= 0 && cached <= grown;
      respond(
        counted,
        {
          total: grown,
          uncached: known ? grown - cached : "MISSING",
          cacheRead: known ? cached : "MISSING",
          cacheWrite: "protocol_default",
        },
        null,
      );
      continue;
    }
    if (!turn) continue;
    if (method === "turn/completed") {
      // Model output after the last counted update: a response whose usage never arrived.
      if (turn.open && turn.pending) respond(turn, null, "response_usage_missing");
      turn.completed = record(params["turn"])["status"] === "completed";
      turn.open = false;
      continue;
    }
    if (method !== "item/started" && method !== "item/completed") continue;
    if (frame.summarised) {
      // A completion repeats a start already read; its size is the output. Its outcome is lost
      // with it, so the item's stays unknown. A start may have been a call that reaches an agent.
      if (method === "item/started") {
        turn.steps.push({ kind: "hole" });
        if (turn.open) turn.pending = true;
        maybeAgent();
      }
      continue;
    }
    const item = record(params["item"]);
    const id = text(item["id"]) ?? "";
    const root = roots.get(turn) ?? null;
    if (!turn.seen.has(id)) {
      turn.seen.add(id);
      if (reachesAgent(item)) carried.set("subagent", true);
      if (item["type"] === "contextCompaction") loseBaseline(params["threadId"]);
      // Input written to a running process: that process outlives its item.
      if (item["type"] === "commandExecution" && item["source"] === "unifiedExecInteraction")
        background();
      const made = codexStep(item, root, turn);
      if (made) {
        turn.steps.push(made);
        turn.tools.set(id, made);
        if (made.shell === true) running.add(made);
        if (declined.has(id)) made.declined = true;
        resolveCodex(made);
      }
      if (turn.open && (made !== null || MODEL_OUTPUT.has(text(item["type"]) ?? "")))
        turn.pending = true;
    }
    const step = turn.tools.get(id);
    if (!step) continue;
    if (step.kind === "edit" && step.shell !== true) retarget(step, item, root);
    if (method === "item/completed") {
      step.reported = codexOutcome(item);
      resolveCodex(step);
      running.delete(step);
    }
  }
  return turns;
}

function sum(inputs: ReadonlyArray<InputTokens | null>): InputTokens | null {
  if (inputs.length === 0) return null;
  let total = 0;
  let uncached: number | Missing = 0;
  let cacheRead: number | Missing = 0;
  let cacheWrite: number | "protocol_default" = 0;
  for (const input of inputs) {
    if (input === null) return null;
    total += input.total;
    uncached =
      uncached === "MISSING" || input.uncached === "MISSING"
        ? "MISSING"
        : uncached + input.uncached;
    cacheRead =
      cacheRead === "MISSING" || input.cacheRead === "MISSING"
        ? "MISSING"
        : cacheRead + input.cacheRead;
    cacheWrite =
      cacheWrite === "protocol_default" || input.cacheWrite === "protocol_default"
        ? "protocol_default"
        : cacheWrite + input.cacheWrite;
  }
  return { total, uncached, cacheRead, cacheWrite };
}

function plannedTask(message: string | null): DiscoveryTurn["plannedTask"] {
  const at = message?.indexOf(PLANNED_TASK_PROMPT_LEAD) ?? -1;
  if (message === null || at < 0) return null;
  const sent = message.slice(at);
  const revision = /\n\nPlan revision (\d+)\b/.exec(sent)?.[1];
  const taskId = [...sent.matchAll(/\n\nTask ([^\n]+)\n/g)].at(-1)?.[1];
  if (revision === undefined || taskId === undefined) return null;
  const form = / is unchanged\. Its full text was sent earlier /.test(sent) ? "reference" : "full";
  return { taskId, revision: Number(revision), form };
}

function measureTurn(turn: Turn, index: number, provider: Provider): DiscoveryTurn {
  const flags = new Set(turn.flags);
  // A wake was possible before the turn, or before its run began (Claude), or the turn taken for
  // the client's turn/start was another (Codex): which run is its own, and so every value in it,
  // is not known.
  if (turn.boundaryUnknown)
    return {
      index,
      plannedTask: plannedTask(turn.message),
      deliveredTextChars: turn.message?.length ?? "MISSING",
      completed: false,
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [],
      outsideWorkspaceEdits: [],
      discoveryBeforeFirstEdit: "MISSING",
      unclassifiedShellBeforeFirstEdit: "MISSING",
      shellWritesBeforeFirstEdit: [],
      otherToolsBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: [...flags].sort(),
      missingReasons: ["turn_boundary_unknown"],
    };
  const reasons = new Set(turn.reasons);
  // The window ends at the first workspace edit whose outcome confirms success. Denied and failed
  // edits before it, and edits wholly outside the workspace, did not change it, so the reads
  // after them still count.
  const edit = turn.steps.find(
    (step): step is ToolStep =>
      isTool(step) &&
      step.kind === "edit" &&
      step.place === "inside" &&
      step.outcome === "succeeded",
  );
  const at = edit ? turn.steps.indexOf(edit) : -1;
  const before = at < 0 ? turn.steps : turn.steps.slice(0, at);
  const calls = before.filter(isTool);
  const edits = calls.filter((step) => step.kind === "edit");
  const attempts = edits.flatMap((step) =>
    step.place === "outside"
      ? []
      : [
          {
            tool: step.name,
            outcome: step.outcome,
            ...(step.place === "inside" ? {} : { target: "unknown" as const }),
          },
        ],
  );
  const outside = edits.flatMap((step) =>
    step.place === "outside"
      ? [{ tool: step.name, paths: step.paths ?? [], outcome: step.outcome }]
      : [],
  );
  const writes = calls.flatMap((step) =>
    step.kind === "write"
      ? [{ command: (step.command ?? "").slice(0, 160), outcome: step.outcome }]
      : [],
  );
  // Each of these could be the real first change to the workspace.
  const hidden = before.some((step) => step.kind === "hole");
  const delegated = before.some((step) => step.kind === "subagent");
  const backgrounded = before.some((step) => step.kind === "background");
  const unknownEdit = attempts.some((attempt) => attempt.outcome === "unknown");
  const untargeted = new Set(
    edits.flatMap((step) =>
      step.place !== "inside" &&
      step.place !== "outside" &&
      step.outcome !== "denied" &&
      step.outcome !== "failed"
        ? [step.place ?? "edit_target_unknown"]
        : [],
    ),
  );
  // A shell write from an edit construct whose targets are not established says so too.
  for (const step of calls)
    if (
      step.kind === "write" &&
      step.outcome !== "denied" &&
      (step.place === "edit_target_unknown" || step.place === "workspace_unknown")
    )
      untargeted.add(step.place);
  const shellWrite = writes.some((write) => write.outcome !== "denied");
  const unclear = calls.some((step) => step.kind === "unclassified" && step.outcome !== "denied");
  // A tool or item the meter does not model may have changed anything, unless it never ran.
  const unknownTool = calls.some((step) => step.kind === "unknown" && step.outcome !== "denied");
  if (at < 0) reasons.add("no_first_edit");
  if (hidden) reasons.add("unreadable_record_before_first_edit");
  if (delegated) reasons.add("subagent_activity_before_first_edit");
  if (backgrounded) reasons.add("background_activity_before_first_edit");
  if (unknownEdit) reasons.add("edit_outcome_unknown_before_first_edit");
  for (const place of untargeted) reasons.add(place);
  if (shellWrite) reasons.add("shell_write_before_first_edit");
  if (unclear) reasons.add("unclassified_shell_before_first_edit");
  if (unknownTool) reasons.add("unknown_tool_before_first_edit");
  // Where the window ends is known; with an unclassified command in it, not what it holds.
  const windowKnown =
    edit !== undefined &&
    !hidden &&
    !delegated &&
    !backgrounded &&
    !unknownEdit &&
    untargeted.size === 0 &&
    !shellWrite &&
    !unknownTool;
  const bounded = windowKnown && !unclear;

  const of = (kind: ToolKind) => calls.filter((step) => step.kind === kind).length;
  const read = of("read");
  const search = of("search");
  const listed = of("list");
  const shellRead = of("shell_read");
  // Tools that are neither discovery nor edits, unknown ones included.
  const others: Record<string, number> = {};
  for (const step of calls)
    if (step.kind === "other" || step.kind === "unknown")
      others[step.name] = (others[step.name] ?? 0) + 1;

  const unread = (responses: ReadonlyArray<ResponseUsage>) => {
    const gaps = responses.filter((response) => response.input === null);
    for (const gap of gaps) reasons.add(gap.reason ?? "response_usage_missing");
    return gaps.length > 0;
  };

  if (!turn.completed) reasons.add("turn_not_completed");
  // Claude's result usage is the provider's own total for the main agent's turn (its main loop:
  // no Task subagent, sidechain or auxiliary call) on the per-response fields, so a response
  // without usage does not make it MISSING. Codex reports no turn total:
  // the total is the sum of the turn's responses, MISSING when any of them is.
  const totalInput = !turn.completed
    ? null
    : provider === "claude"
      ? sum(turn.results)
      : unread(turn.responses)
        ? null
        : sum(turn.responses.map((response) => response.input));
  if (turn.completed && totalInput === null) reasons.add("turn_total_usage_missing");

  // Every response from the turn's start to the editing one must be read.
  let inputBefore: InputTokens | null = null;
  if (edit && bounded && turn.completed) {
    const upTo = turn.responses.findIndex((response) => response.key === edit.response);
    const window = turn.responses.slice(0, upTo + 1);
    if (upTo < 0) reasons.add("response_usage_missing");
    else if (!unread(window)) inputBefore = sum(window.map((response) => response.input));
  }

  // Codex's numerator and denominator are sums of the same checked responses. Claude's turn
  // total is shown to share the responses' basis only when every response adds up to it.
  let sameBasis = provider === "codex";
  if (provider === "claude" && totalInput) {
    const responses = sum(turn.responses.map((response) => response.input));
    if (turn.steps.some((step) => step.kind === "hole") || unread(turn.responses))
      reasons.add("responses_not_reconciled");
    else if (responses && responses.total !== totalInput.total) {
      reasons.add("responses_do_not_reconcile_with_turn_total");
      inputBefore = null;
    } else sameBasis = responses !== null;
  }

  return {
    index,
    plannedTask: plannedTask(turn.message),
    deliveredTextChars: turn.message?.length ?? "MISSING",
    completed: turn.completed,
    firstEdit: edit ? { tool: edit.name } : null,
    attemptedEditsBeforeFirstEdit: attempts,
    outsideWorkspaceEdits: outside,
    discoveryBeforeFirstEdit: bounded
      ? { read, search, list: listed, shellRead, total: read + search + listed + shellRead }
      : "MISSING",
    unclassifiedShellBeforeFirstEdit: windowKnown ? of("unclassified") : "MISSING",
    shellWritesBeforeFirstEdit: writes,
    otherToolsBeforeFirstEdit: hidden ? "MISSING" : others,
    inputBeforeFirstEdit: inputBefore ?? "MISSING",
    totalInput: totalInput ?? "MISSING",
    shareOfInputBeforeFirstEdit:
      inputBefore && totalInput && sameBasis && totalInput.total > 0
        ? inputBefore.total / totalInput.total
        : "MISSING",
    flags: [...flags].sort(),
    missingReasons: [...reasons].sort(),
  };
}

/**
 * Measures every turn that a message started, from one thread's log lines in the order written
 * (rotated files oldest first).
 */
export function measureDiscovery(lines: ReadonlyArray<string>): DiscoveryReport {
  const { frames, provider } = readFrames(lines);
  const turns =
    provider === "claude" ? claudeTurns(frames) : provider === "codex" ? codexTurns(frames) : [];
  return {
    version: 1,
    provider,
    basis: provider ? BASIS[provider] : "",
    classifier: CLASSIFIER,
    unreadableRecords: frames.filter((frame) => frame.unreadable).length,
    turns: provider ? turns.map((turn, i) => measureTurn(turn, i, provider)) : [],
  };
}
