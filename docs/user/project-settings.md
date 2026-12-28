# Settings and project overrides

codeQomposer separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each environment, like Conversations, Worktrees, and Source Control).

## Scope and inheritance

Use the **Applies to** line at the top of Settings pages (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing. Pages that only hold device preferences, or that manage connections, omit it.

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree. Providers and diagnostics show one machine at a time.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Reset a setting to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default. It turns amber when environments disagree.
- **Per-project providers**: With a project selected in **Settings → Providers & models**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.
- **Restore defaults**: Lists the changes before you confirm, and resets only that page's preferences on this device. Project and server settings stay as they are.

## Reuse agent settings

Open **Settings → Agents** to save the permissions and reply behavior you choose as a profile on this device. Review the values and scope before applying it. A profile holds no credentials, and later changes to it don't follow. Project overrides stay in place until you reset them.

## Review project setup

Open **Project overview → Agent Setup**, or choose **Agent Setup** in a conversation’s **Thread details**. For grouped projects, check the selected folder and machine. **Global** and **This project** open the corresponding settings. Detected provider files are read-only in this view.

**Context Insights** estimates the cost of instructions, tool schemas, skill descriptions and the Knowledge map before you send a message. Providers can defer tools or load different instructions. Unknown schema costs are excluded. Actual token use varies by provider.

## Investigate a failure

Open **Project overview → Production** for GitHub Actions and deployments on the project’s `origin` repository. Choose **Investigate failure** to start a separate draft with available log excerpts and commits since the last successful deployment. Review the evidence and remove sensitive text before sending. Missing logs or a missing comparison are reported in the draft.

Choose **Prepare fix** to start an editable worktree draft for a failure or approved alert with a matching GitHub commit. Check its base before sending. The agent is asked to reproduce the problem, make a local fix and run focused tests. Review the diff and use **Approve & PR** on the fix branch when ready. You can also return to the review through **Changes**. No rollback or deployment is triggered by the alert.

For alerts from other services, enable [Workflows](./workflows.md). Open **Production → Connect a webhook**, create the workflow and copy the secret path into the monitor's HTTPS destination. Keep that path private. Send a JSON POST such as `{"sha":"a12bcde","environment":"staging","branch":"main","alertId":"evt-32"}`. Reuse the same `Webhook-Id` on retries. Keep credentials and raw logs out of the request.

Review the alert in **Needs you**. After approval, use **Investigate alert** in Production. You can select a configured monitoring MCP server to request a read-only lookup. Even without GitHub, you can prepare a draft from an approved alert. Approval alone never sends the draft, rolls back or deploys code.

## Project tools and handoffs

- **Library** holds saved websites, images, documents and notes. **Open chat** returns to the source, and the **Context** menu opens activity and handoffs for that conversation. Restoring an earlier version adds a local reference and leaves your project files unchanged.
- **Settings → Tools & MCP** shows integrations and project access. **Test** checks which tools a server reports without running one. If you can manage providers, choose **Configure** on a codeQomposer tool group to set rules for the selected project: **Ask** waits up to five minutes for a one-time decision in that chat, and **Off** hides the tool and blocks calls. Servers connected directly to Claude or Codex are read-only here.
- **Activity** shows a request and its result.
- **Hand off** on an artifact, or a draft from a tool result, starts a new conversation in the same project with only the material you select. Check the recipient, exact excerpt and file contents for sensitive information, then choose **Save draft** (kept on this device) or **Send handoff**. To continue with conversation history instead, see [portable handoffs](./portable-handoffs.md).

## Pin, archive, and delete projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Workspace**).
- **Archive**: Archive finished projects in **Settings → Workspace**, under **Archive or remove** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; **Unarchive** them from the same page.
- **Delete** (web/desktop): [Group threads by project](./thread-sidebar.md#group-threads-by-project) and open **⋯ → Delete project**. Stop its running threads first, and choose the machines to remove it from. This permanently removes the project and its conversations, including archived ones. The project folder, its files, and Git branches stay on disk.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: Open the project in **Settings → Workspace** and select **Choose icon** for an icon, emoji, or monogram, or **Choose file** for an image (applies across checkouts). Without one, codeQomposer generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Workspace → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; codeQomposer names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch names**: With **Naming** on **Local**, the conversation and its branch take the words of your first message and no model is asked. With **AI-assisted**, choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (macOS beta)**: Enable **Settings → Advanced → Labs → Fast worktree checkout** (Git 2.42+) to clone new worktrees via APFS copy-on-write from a local cache. Falls back to normal checkout for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup in **Settings → Workspace → Worktrees → Worktree cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Limit worktrees per project**: Removes the oldest worktrees of settled or archived threads once a project has more than the number you choose. It never removes one with edits, untracked files, or unique commits, so a project can stay over its limit. Useful after [comparing models](./thread-sidebar.md#compare-models), which creates one worktree per model.
- **Safety**: Pinned threads, active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only).
- **Delete with deleted threads**: Enable **Delete worktrees with their conversation** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Advanced → Maintenance and storage** to run rules immediately. **Last run** shows what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods under **Artifacts and logs** in the same section. **Preview captures** shows how much space saved site versions use; past the limit the oldest are removed, but never your comparison reference or a version you are comparing.

## Keep the default branch current

Enable **Settings → Source Control → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Automations

Show **Automations & Devices** in **Settings → Features**. Create and manage scheduled tasks in **Automations** in the sidebar (mobile: **Settings → Scheduled tasks**). Press `/` to find a task across connected machines.

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone unless you choose one. **Once** uses your local time zone (runs on reconnect if offline). **Preview run** shows the next start and destination without running the agent.
- **Destination**: Choose a new thread for each run, one thread that continues, or one thread that starts a fresh session each run. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list. **Skip a run if the last one is still going** avoids overlap. **Stop run** interrupts one run and keeps its conversation.
- **Inbox** (web/desktop): Groups approval requests, failures, results and skipped deliveries. Choose which events appear there and which send alerts on this device.

### Webhook automations

Choose **When a service calls** (**On webhook** on mobile) as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL requires a [T3 Connect](./remote-access.md) tunnel, which codeQomposer does not include; without one, the editor shows only the URL's path. Click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands. This doesn't guarantee the agent ignores what the text says.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`). Without one, anyone with the URL can start a run.
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; other requests are logged as **Skipped by a filter**.
- **Deduplication & combining**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Combine key** with **Combine for**, a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Combined updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: By default, offline environments return an error. Enable **Settings → Connections → Sharing and access → Hold webhooks while offline** to buffer T3 Connect webhooks for up to 24 hours, and optionally set **Skip requests older than** on the task.
- **Debugging** (web/desktop): **Send test delivery** checks a sample without contacting the service or starting an agent. Open **Recent requests** from a task's menu to inspect recent payloads and rendered prompts.
