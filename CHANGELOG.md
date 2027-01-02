# codeQomposer release highlights

## 0.2.3

**Before upgrading**, back up your codeQomposer data. This update changes the local database to track handoff revisions. In-app rollback to 0.2.2 is unavailable.

- Find projects, **Needs you** and **PRs & Issues** in one sidebar. Press **Ctrl+B** to show or hide it. Open **Library** and **Automations** from **Ctrl+K**.
- Add codeQomposer to your phone’s Home Screen from the Projects drawer. On iPhone or iPad, use **Share → Add to Home Screen** in Safari. Keep the host computer awake and connected.
- In **Team Chat**, attach, paste or drop files and images for a teammate. On phones, tap **+** while typing to switch recipients, show the Room or stop the team.
- Revised handoffs update the request you already have. Reviewers can return a passing verdict with evidence to the requester, and leads can send remaining browser checks to QA.
- Choose a template and avatar when creating a role. New **Product & QA** roles start with **Full access** where permitted, or the highest allowed mode. Check the permissions before saving.
- Switch between Design, Preview, PR and Diff in one tab bar. Fixes a designer makes during the same turn keep the same version number.
- When the next desktop update is ready, open **What’s new** from the app or a paired browser. Choose **Later** to dismiss the banner for that version and return to **Settings → About** when you’re ready.

## 0.2.2

- See the whole team in the panoramic **Studio Room**. Each role now has one conversation across Team Chat and its own desk. If you had two chats for a role, find its earlier private conversation under **Earlier chats** in the Role panel.
- Turn on **Auto-collaborate** to let teammates hand work to each other without asking each time. It’s off by default. Use **Stop** for one teammate or **Stop team** to end the group’s work and clear queued automatic handoffs.
- New roles start in **Auto**. Change access in the composer or Role Card and both stay in sync. If a provider can’t enforce **Read-only**, you’ll see a warning before sending.
- Open **Designs**, **Preview** or **PRs** directly from Team Chat. Search older versions and compare saved pages without scrolling through the conversation.
- **Adaptive** headroom starts heavy jobs based on available memory. It leaves room for other apps and queues extra jobs when memory runs low.
- Recover a Swarm after a restart, or choose **Close Swarm** to stop unfinished work and start again without losing the spec, messages or commits. New Swarms use an eligible Reviewer on your team by default.
- Claude keeps connectors and plugins out of read-only roles and independent Swarm reviews. Your other chats keep their usual setup.

**Before upgrading**, back up your codeQomposer data. This update changes the local database for shared role chats and handoff recovery. In-app rollback to 0.2.1 is unavailable.

## 0.2.1

- Turn on **Studio Room** in **Settings → Features** to chat with your project team. Type **@** to address one role. Choose **Focus** to hide the sidebar. For a one-on-one chat, select a teammate’s desk and choose **Open chat**. Use **Back to room** to return to the group.
- Give each role an avatar and send teammates messages with links to notes, designs, tasks or commits. Agents can suggest who should design, build or review a change. Even a read-only reviewer can propose a fix. You decide whether to edit, approve or dismiss each handoff.
- Follow one shared Swarm board from any chat in the project. Choose who can edit the plan. Once every task is verified or cancelled, start another Swarm in the same chat without losing earlier specs or commits.
- Choose **Merge into lead** to bring a worker’s checked changes from a separate Git worktree into the lead’s branch. The lead verifies the merged result. Reviewers can send findings directly back to the worker when it’s safe to do so.
- Find saved design versions under **Knowledge → Designs** when built-in notes are enabled. From a Design role’s chat, choose **Implement in repo** to send a teammate an exact copy to build from, even if you keep editing the original.
- The **Adaptive** preset adjusts heavy work to the memory available on your machine. Tasks waiting for headroom share one row you can expand.
- The Windows desktop app tries port `3873` first so it can run alongside T3 Code. Check the port in any saved local network address. Pairing now explains how to make the host reachable from another device.

**Before upgrading**, back up your codeQomposer data. This update changes the local database for Studio Room and handoff recovery. In-app rollback to 0.2.0 is unavailable.

## 0.2.0

- Open a role in Team to continue its conversation. Approved handoffs arrive in that same chat. Use **Archive & reset chat** for a fresh start, or choose an earlier chat to pick up where you left off.
- Review and edit each role’s working memory separately from its standing instructions. Turn on **Update memory automatically** to capture decisions and next steps when you approve a handoff or a long conversation is about to be compacted.
- Find relevant sections throughout long Markdown notes, including text beyond the first 16 KB. Open **Sources** to see what the agent received.
- Start a chat or create a role directly from Project Overview. The Welcome screen shows which feature preset is active.
- Search large conversation histories with fewer repeated scans. Pull request watches also do less work when checking long lists of comments and approvals.
- Pair with the codeQomposer desktop app using the link printed by the packaged server. Existing T3 pairing links remain supported.

The Windows update changes local storage for role memory. Keep a backup before upgrading. The in-app rollback feature cannot return this version to 0.1.1.

## 0.1.1

Added project teams, approval-based handoffs, editable Swarm tasks, machine resource controls and optional tools in Settings.

## 0.1.0

Introduced the Windows public beta with Knowledge, Swarm and signed in-app updates.
