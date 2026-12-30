# Project knowledge and Swarm

## Connect Markdown notes

Every new project gets a private Markdown vault on its machine. Turn on **Knowledge Vault** in **Settings → Features**, then open **Knowledge** beside the chat. Obsidian `[[wikilinks]]` work without installing Obsidian.

In **Settings → Knowledge**, select the project and choose **Import from Obsidian or Markdown** for a one-time copy. Existing notes are skipped. Editing an imported note leaves the source file alone.

To keep using the original files, choose **Link external vault**, then **Map folder** under the project. Share only the folders its agents should see. **Allow writes** lets approved changes reach those files. Use **Capture here** to pick a writable folder for new notes. Projects previously set up with read-only folders keep that restriction until you enable the built-in vault or allow writes.

Open **Knowledge** to browse, pin or attach notes. Use the gear to manage mappings, imports, the write policy and the map budget. **Always read** includes a note in project context. The map budget limits the index of available notes. Pinned text, search results and attached passages consume additional context. Notes up to 2 MiB can be read and searched. Edit notes over 256 KB in the app you keep them in. Check **Project overview → Agent Setup** for estimated costs.

Use **Reference a note** or type **@note** to attach a note. Only your own picks appear above the composer. Click a chip to read it or remove it to exclude that note from this message. To withdraw access, remove the project mapping. Text already sent to a provider cannot be recalled.

When you send a message, the server looks for relevant notes and skips unchanged notes already sent to the session. A new session, compaction or a revised Swarm spec refreshes eligible notes. Only the newest version of a Swarm spec is suggested. You can still search for or attach an older one. Attach a note to send it again.

Click a linked `[[note]]` in a reply to open it. Ambiguous names stay as text. **Sources** shows the notes sent or read during that turn, with the revision and an excerpt. A note can appear here even if the reply doesn't cite it.

### Choose how agents save notes

| Policy             | New notes            | Changes to existing notes     |
| ------------------ | -------------------- | ----------------------------- |
| Strict             | Review before saving | Review before saving          |
| Balanced (default) | Save with Undo       | Review the diff before saving |
| Auto               | Save with Undo       | Save with Undo                |

In Design, agents can capture new notes in the built-in vault only. If a note changed after a proposal, review the latest copy before trying again. Use **Save to Knowledge** to record decisions after a Swarm run, settlement or a linked merge.

## Give a project its own team

Turn on **Agent Team** in **Settings → Features**, open a project and choose **+ Role** in the sidebar. Start from a template or write your own instructions. Each project keeps its own roles. **New chat** still starts an ordinary conversation.

Each role has one chat. Choose the role in Team to return to it. Its chats stay out of the project's chat list and appear in search. Model and workspace defaults apply when a role starts a new chat. Read-only roles require a provider that can enforce read-only access. The tool server list limits the project's configured connections.

For a clean start, open the role's **···** menu and choose **Archive & reset chat**. The role gets a new chat and keeps its instructions and memory. The old chat moves to **Earlier chats** in the Role panel. Choose **Undo** right away, or **Use as this role's chat** later, to bring it back.

Each role has a Markdown note under `cq-internal/roles/` in the project's internal vault. Edit it in the Role Card. If the file goes missing or exceeds 4,000 characters, the role uses its last saved instructions and shows a warning. Other notes in the same folder remain ordinary project notes.

A role also keeps a short **Memory** of decisions, active work and gotchas, and brings it to each new chat. Only that role reads its memory. It can't be pinned or attached for other chats. You can read or edit it in the Role panel or in Knowledge. With **Update memory automatically** on, codeQomposer adds to it after handoffs and before a long chat is compacted, using the project's text generation model. **Refresh now** does the same on request. If the project's write policy is **Strict**, automatic updates stop and only **Refresh now** or your own edits change it.

To pass work to another role, choose **Hand off** and add a short summary. You can include a commit, a verified Swarm task or project notes. Review the draft in chat, edit it or dismiss it. Even when an agent suggests a handoff, only **Approve & send** sends the work. Open the destination from the card or its unread badge in Team.

If the Swarm spec changes or a task reopens before approval, dismiss the old draft and attach the newly verified task. To review a new Swarm spec before workers start, include “pause after spec” in the handoff.

Archive a role to take it off the roster. Its memory and waiting handoffs stay as they are until you restore it from the archived roles list. Hiding Agent Team keeps the roles, notes and conversations on the machine.

## Split work with Swarm

Turn on **Swarm** in **Settings → Features**. Choose **Swarm** in the composer and describe the outcome, constraints and checks. You can also start a message in Code with “swarm this” or “split this across three subagents” and describe the work in the same message. The conversation stays in the same thread.

**Auto-dispatch** starts the first available tasks when the lead writes the spec. These agents use your configured providers and can consume additional quota. To review the plan before workers start, select **Pause after spec** or write “Swarm this, pause after spec.” The lead can still draft the plan. Choose **Dispatch tasks** when you’re ready for workers to start.

### Change a task or the spec

Open **Swarm** and choose a task to see its conversation, checklist and diff. Edit its instructions and acceptance criteria, or use **Steer** for a message the lead can also see. For a queued task, you can change who does the work, its dependencies and checkout, or cancel it. Remove any dependencies on the task before cancelling it.

Give each task a scope such as `src/checkout` or `src/footer.tsx`. Use paths relative to the repository. Shared tasks with overlapping scopes wait their turn. Worktrees let overlapping tasks run in parallel. Check the overlap and resolve any conflicts before integrating the results. A scope helps coordinate changes. It does not limit file access.

For a change that affects the whole plan, open **Spec**, edit it and choose **Save & reconcile**. The lead compares revisions, updates affected tasks and flags dependent work for another review. Unaffected verified tasks keep their results. If dispatch is paused, choose **Dispatch tasks** when ready. A dependent worker receives the completed work it needs, including changed files and verification notes.

Use `[[Folder/Note]]` in the spec to point workers to specific project guidance. When the built-in vault is active, **Knowledge → Swarm docs** keeps read-only copies of published specs on this machine. Linked Obsidian folders are left alone. After verification, **Save to Knowledge** offers a draft of the decisions and results. Edit it before saving or dismiss it.

### Verify the result

Implement an approved Design snapshot before verification. Later changes to an implemented design stay in code and Preview unless you ask for a visual rethink.

Integrate worktree commits into the lead branch, then commit any remaining changes. A squash or cherry-pick can leave the original commit outside the branch history. Ask the lead to run checks on the clean, integrated commit after the worker submits. A failed check, a different commit or a new submission requires fresh evidence.

Open the task’s **Checklist** to inspect the verification receipt. It shows the commit, commands and output. Providers must report a completed command and its exit code. For a documentation-only change, the lead can record a reason for waiving checks. A waiver is shown separately from a passing test. You can also ask for an independent read-only review.

Once all remaining tasks are verified against the current spec, review the integrated changes. Choose the branch’s push or pull request action when ready. Verification by itself does not publish anything.

### Share machine resources

Under **Settings → Agents → Resource management**, choose a preset for the connected machine. **Adaptive** uses available memory and CPU load. **Custom** lets you reserve memory for other apps, give the active project priority and set separate limits for delegated agents and heavy commands. Switching presets keeps your custom values.

Builds, tests, lint and browsers that use Headroom share one queue. Work starts automatically when there’s room. **Run now** asks to start one waiting job early and can still be refused when memory is low. Stop the task to cancel its wait.

codeQomposer can wrap supported commands in Claude Code and terminals it runs for ACP agents. For other shells, an agent can prefix a permitted command with `"$T3_HEAVY_RUN" --` or `& $env:T3_HEAVY_RUN --` in PowerShell when the variable is available. External provider servers and commands run outside the helper may fall outside these limits. Windows caps memory for the whole command tree. Linux needs a usable systemd user scope for a hard memory cap.

### Walk through changes

Choose **Walk through changes** on a verified task or a finished board. Step through the spec and checklist, open the matching diff and jump to the file. The diff shows the verified commit. The editor shows the current file, where lines may have moved. Checks cover the task as a whole. Review suggested matches and any gaps before you approve.

The walkthrough uses saved evidence locally without a model call. It stays available when you reopen it. After the spec or results change, choose **Refresh walkthrough** once the work is verified again.
