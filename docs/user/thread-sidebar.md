# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so codeQomposer blocks branch switches while one is running.

On web and desktop, **Projects** shows or hides the project list. Open Preview, Files, Terminal or Changes beside the same conversation, and drag a divider to resize it (double-click or press Enter to reset). Save an arrangement on this device in **Settings → Workspace → Customize layout**.

Use **Library** for finished work and links back to the source chat. For scheduled tasks and webhooks, turn on **Automations & Devices** in **Settings → Features**, then open **Automations**. **Settings → Connections** lists the machines that run work and the clients that can reach them.

## Triage work across projects

On web and desktop, choose **Needs you** to see questions, approvals and stopped work by project. Answer a simple question from the sidebar, or open the thread to review a permission request or give a longer answer. **Working** shows running threads and their latest activity. **All** returns to your list with the same projects folded.

Open **Conversations → Needs you** for decisions across projects. Filter by request type, project, machine or chat, press `/` to search, and use the arrow keys and Enter to open a request.

- Check the machine and the exact action before you approve it.
- Moving to another request keeps your draft. **Back to inbox** returns to the same request and filters.
- Snoozing a request on this device leaves the agent waiting.
- If someone answers elsewhere, the request leaves the waiting list. Copy any unsent text before dismissing the notice. **History** shows decisions you sent from this session.

## Filter the thread list

On web and desktop, open **Projects** beside Search. If you have multiple environments, expand **All environments** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All environments** to show everything again.

The app remembers your choices on this device. New environments appear by default. If you hide the last environment that contains your selected project, the filter switches to **All projects**. If you uncheck every environment, the app remembers the project and restores it when you select an environment that contains it.

## Start a thread

- **Web and desktop**: **New chat** starts the draft in the project you are working in, or in the project the sidebar is filtered to; otherwise it asks. You can also start one from a project's own menu. To continue in the worktree you last used, choose **Previous worktree** in a new thread's **Workspace** menu.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default. Branch and workspace mode come from your configured defaults.

Before sending, select the project name above the composer to move the draft to another project. To pick up earlier work, choose one of the recent conversations below the composer or **Project overview** for the full list; your draft stays.

### Start without a project

Threads don't require a project. Click **or start without a project** under a new thread's heading, pick **No project** in the project menu, or press `mod+alt+n` (web and desktop). The thread starts in its own folder, `~/.t3/scratch/<date>-<slug>-<id>` (the `scratch` folder of your codeQomposer data directory).

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your codeQomposer data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu, check the folder and name, then **Create project**. All files stay in place and other threads in that folder join the project. To start a repository, choose **Initialize Git** in [Git actions](./source-control.md#git-actions).

### Start in the background

On web and desktop, choose **Run in background** above the composer or press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch. With **New worktree**, each one gets its own worktree.

The same shortcut in an existing idle thread sends your message and opens the next thread in the list. After the last thread, it opens a new one. If sending already needs `Cmd/Ctrl+Enter`, add `Shift`.

### Compare models

In a new Git conversation, open the model picker, choose **Compare**, select another model and choose **Use both**. From an existing conversation, choose **Compare models** in the header and **Add model** in the new draft. `Shift`-clicking models in the picker also selects several. Check each account, the shared context and the base branch first: each model uses its own allowance and gets a separate chat and worktree at the same commit. Uncommitted edits stay in your checkout.

Results open automatically; reopen **Compare results** from Conversations. Press a number key to switch results, or use **Split** and **Slider** to see two together. Previews open **Live**, so you can click and type in each model's page. **Snapshot** and **Slider** show the picture saved when the model finished. If a page has closed, choose **Open live page**.

- **Pick** saves a favorite on this device, and **Undo** clears it. **Continue with this result** opens that chat and worktree.
- **Use this result** shows the exact changes and destination. Only **Apply** writes files, leaving them unstaged. A different starting commit or overlapping local edits block it.
- **Combine parts** lets you pin details from both previews and write notes, then **Review draft** opens an unsent draft for a new worktree.

### Follow and resume runs

Open **Conversations → Live** or search for runs in the command palette. Open a run to see its steps, checks, files and any saved preview. **History** includes previous and snoozed conversations. Settled ones stay hidden, in search results too, until you select the button that shows them or choose the **Settled** filter. A project's overview works the same way; for older settled conversations its button opens **History** with that filter. Choose **Archived** to restore a chat, or **Manage archive** to delete one.

For a paused run, open **Choose account**, select an available account and model, then choose **Continue to recovery**. Check the account and checkout before choosing **Resume**: the agent continues with the current files, and earlier attempts stay available. To inspect a finished result before writing anything to the original checkout, choose **Review before applying**.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them. A chat with a handoff waiting can move once you approve or dismiss it. A chat with a Swarm board stays in its project.

If a turn fails because its workspace folder is missing, codeQomposer pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by codeQomposer. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back. In a window narrower than 1280 pixels it starts hidden so the chat has room. Showing it there does not change your choice for wider windows.
- **Rows**: Choose what each thread's row shows, and where, in **Settings → Appearance → Sidebar thread rows**. Rows show the branch by default.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and [attach them](./composer.md#attach-files) to its composer.
- **Pin and reorder**: Pin a thread from its menu or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). On mobile, use **Arrange threads** or **Move up / Move down** in the thread menu. Custom order syncs across devices (requires an up-to-date server).
- **Undo** (web/desktop): Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Agents → Text generation → Title instructions** (global or per-project).

### Working section

Enabled by default (**Settings → General → Working section**, per device). Unpinned threads that are actively running—or waiting on subagents, watched PRs, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input. Threads in a group (beta) stay with their group in Active or Pinned.

On web and desktop the section applies to the single list, because [project folders](#group-threads-by-project) have no Working section. There, drag a thread in **Active** to change its position. When a thread returns from **Working**, it goes to the top of **Active** and the other threads keep their order.

### Thread groups (beta)

Enable **Settings → Advanced → Labs → Thread groups** for each machine. The setting belongs to the machine, so web, desktop, and mobile all follow it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and on different machines. On web and desktop, active threads show their group in the single list; with [project folders](#group-threads-by-project) they stay in their project's folder instead.

**Add to group** and **Move to group** hide a group once all its threads are settled. Reopen a thread to list the group again. Typing a listed group's name joins it. Typing a settled group's name creates a separate group.

- **Add threads** (web/desktop): Open a thread's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a thread out.
- **Add threads** (mobile): Long press a thread and open **More** (iOS) or **More → Organize** (Android). **Add to group** lists the groups to join and **New group…**, which asks for a name. When there is no group to join, **Add to group…** asks for a name right away. For a thread already in a group, **More → Group** (iOS) lists the other groups, **New group…**, and **Remove from group**; on Android, **Move to group** and **Remove from group** show.
- **Add several threads** (web/desktop): Select the threads and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the thread, or any selected thread, is already in a group.
- **Start a thread in a group** (web/desktop): Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or on more than one machine, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped threads.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started on a linked machine when both machines have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, on this machine and on linked machines. Ask one to organize your threads, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: On web and desktop, grouped rows follow your sidebar row settings and show the provider icon without the model name. On mobile, rows show only the details that differ between the group's threads.
- **Collapse a group**: Click or tap its heading. Groups in **Snoozed** and **Settled** start collapsed. On web and desktop, a collapsed group shows its most urgent thread status in place of the count. Mobile shows a status dot. Working and waiting threads take priority over unread results. The thread you have open stays visible. Each device remembers which groups you opened or closed.
- **Act on the group**: Right-click the group's heading or open its **⋯** menu (web/desktop), or long press the heading or tap its **⋯** (mobile). It ungroups the group's threads, or opens **Edit group** to change its name and icon. Pin, settle, reopen, snooze, and wake act on the threads under that heading. **Unpin group** in **Pinned** unpins every pinned thread in the group, also threads in other projects and snoozed threads. Snoozed threads stay snoozed. A group with threads in more than one section has a heading in each. Each thread still has its own menu and hover controls. **Settled** lists a large group one page at a time: a count such as **10+** means more of the group's settled threads are below **Show more**.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.
- **Snoozed groups**: A thread you add to a group whose open threads on that machine are all snoozed is snoozed with them, until the latest wake time set when it joins. Settled and archived threads do not count, and a thread that waits on you stays awake.

While the setting is off for a machine, its threads list as normal threads on every device, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads on several machines shows only the threads from machines that have it on.

Mobile cannot start a thread in a group, drag threads, or add several selected threads to a group; use web or desktop for those. Threads on a machine with an older server cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this device has not loaded.

### Group threads by project

On web and desktop, **All** groups threads and drafts into collapsible project folders, with pinned projects first and pinned threads at the top of their project. A folded project keeps the open thread visible. Snoozed, settled and archived threads are below the projects. Each shows how many threads it holds. The **Archived** count stays hidden while a machine is offline or needs a server update. Tags that hide threads also hide it, and hide the **Settled** count while older threads are not loaded.

- Turn off **Settings → General → Group conversations by project** for one list ordered by activity. **Two-line folder rows** adds each thread's branch, pull request and agent below its title. Each device keeps its own choice.
- Drop a thread on another project's folder to open **Move to project…** with that project chosen.
- Set **Settings → General → Project order** to **Manual**, then drag a project heading onto another heading to move the folder and its threads. Pinned projects stay above unpinned projects.
- Use **Move thread** in the row menu to change the order within a folder. For drag-and-drop reordering, switch to **Single list** (dragging a thread onto the composer or another project works in both).
- Choose **Select conversations**, check the rows and open **Actions for selection** to work on several together. `Esc` exits.

### Give a project its own illustration

On web and desktop, open the project's **…** menu and choose **Change illustration**. Pick a scene or describe what to draw, choose a model and select **Draw preview**. Only **Use illustration** saves it, and **Reset** restores the starter scene.

Under **Settings → Appearance → Project illustrations**, turn automatic drawing off or choose a dedicated model. **Current agent** asks the agent in a new chat to draw from context it already has, which uses tokens. A dedicated model receives only the project name and any direction you enter, in a separate request that may cost extra.

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                                            |
| ----------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with **Stop it when the conversation settles**). |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                                     |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Conversations → History → Archived**. Refuses new messages (including from agents and scheduled tasks) until unarchived.    |

An open settled thread is closed: a **Settled** bar stands where you type. Choose **Unsettle** to continue; your draft and attachments are still there. Until then, actions that would start the agent, such as resuming a run or **Run now** on the thread's automation, stay disabled or ask you to unsettle first. You can still answer its open requests, and its scheduled runs still fire.

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail. You can also move or pause the task in **Automations**.

### Settlement rules and hooks

- **Automatic settlement** runs even while your apps are closed. By default, the server settles a thread after 7 days of inactivity or when [its PR](#link-a-pull-request) merges or closes. Messages you send before a merged thread settles don't hold it open. One you send after it settles makes it active again. Active work, pending questions or approvals, and background work the agent is waiting for block automatic settlement. Configure rules in **Settings → Conversations → Settling** (per environment or **All environments**), including **Keep conversations with a pull request**; on mobile, use **Settings → Threads**.
- **Per-thread override**: Click the thread's title above the chat → **Auto-settle behavior → Never** to exempt a single thread. **Follow settings** returns it to the rules.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Unsettle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Stop a dev server on settle**: Turn on **Stop it when the conversation settles** for a project action (or set `"stopOnSettle": true` in `t3.json`) and start the server through that action.
- **Worktree cleanup on settle**: Turn on **When a conversation settles, in its worktree** for a project action (or set `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

### Snooze options

Customize presets in **Settings → Conversations → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it.

Merging or closing a PR can settle the thread if you opened it there, checked it out there, or linked it yourself. This also applies to other PRs in the same stack. While any linked PR is open, merging or closing another PR cannot settle the thread.

An agent can also designate a PR for review when it launches a dedicated thread. That PR can settle the review thread even in a separate worktree. A fork keeps the PR link but loses the review designation. Asking for a review in an existing thread or having the agent link a PR for context doesn’t give it that designation.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches projects, chats, messages and commands together. Select **Chats** to search by title, branch or pull request, or **Messages** for individual matches (use `"exact phrase"` for exact matches); **Back to results** returns to the same search. Use **All machines** to choose a machine. On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Project overview** (web/desktop): Search one project's conversations by title, branch, agent, model or status, and use **Filter by state** to narrow the list. **Usage and timing** shows the project's report for each server.
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a [thread link](./prompt-links.md#share-a-thread) that pastes into any composer as a thread chip. Use **Copy link** in the thread menu (or **Copy thread** on mobile) to force a thread link, or **Copy other → Thread ID** for scripts and the `t3` CLI.
- **Move to another machine**: See [Continue a thread on another machine](./remote-access.md#continue-a-thread-on-another-machine).

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), choose **Resume thread** after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Providers & models → Usage limits** (**Resume after usage limits** / **Snooze until limits reset**; on mobile, **Settings → Threads**). If the provider refuses a scheduled resume without giving a new reset time, codeQomposer retries after 2, 5 and 15 minutes; choose **Cancel auto-resume** or stop the thread to cancel the next retry. Queued messages wait until the thread continues. **Continue** resumes an interrupted reply when the provider supports it.
- **Agent work** (web/desktop): While a turn runs, open **Agents** to see who is working and which steps the provider reported. **Add to composer** puts a direction in your draft. In chat, **Files** filters the activity to edits, and **Checks** shows test and verification commands; a check counts as passed only after a successful exit.
- **Subagents**: Choose **Follow** in chat or select a run beside **Main** to open delegated work; **Run details** shows the task, recent steps and output. Check the name above the composer before sending. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only; message the parent thread instead. See [Subagents](./subagents.md).
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Thread details** on web and desktop stays beside the chat when there’s room and floats over it on smaller screens. Toggle it from the chat header or with `Ctrl`/`Cmd`+`Shift`+`B`. Opening the right panel hides the card until you close the panel or use the toggle again.

  Drag the header to move the card or an edge or corner to resize it. Sections reflow to fit the width. This device remembers the position, width and maximum height. Double-click an edge to fit the contents again or the header to reset both size and position. You can also use **Customize**. With the move handle focused, use the arrow keys to move, `Shift`+arrows to resize and `Home` to reset.

- **Customize thread details**: Choose **Customize** in the card's header, right-click the card, or open **Settings → Appearance → Conversation details** to show or hide rows, including [Git actions](./source-control.md#git-actions).

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Conversations → Composer and messages → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Pop a thread out into its own window (beta)

In the desktop app, enable **Settings → Advanced → Labs → Conversation pop-out windows**. Then choose **Pop out into window** from the thread's title menu, its right-click menu in the sidebar, or the command palette. You can also bind a key to `thread.popout`. The thread opens in its own window, so you can keep it on another screen while you work in the main window.

- A pop-out shows one thread with its thread details, terminal, and right panel. Files, diffs, pull requests, and commands you open or run there stay in that window. It has no thread list.
- To bring a thread back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the thread, and leaves the main window where it is. A running turn and open terminals continue.
- When you follow a link to another thread from a pop-out, its own window comes forward if it has one. Otherwise, the thread opens in the main window. A quote takes you to the quoted text in the window that shows it.
- New threads, Settings, and the command palette open in the main window. The pop-out stays open.
- A browser tab that the desktop app hosts stays in the main window. Its tab in the pop-out offers **Return to main window to view browser**. Side chats and other threads opened as right-panel tabs show again when the thread returns.
- Pop-outs close with the main window.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Choose **Side question** above the main composer, or send `/side <question>` or `/btw <question>`. While following a run, **Side question** opens a separate chat with a removable link to the run.
- **Ask about a passage** (web/desktop): Select text in an assistant message and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent thread's draft stays as it is. The action shows once the thread's worktree is set up, and needs a server that supports side chats.
- Side chats stay in their original project. To continue in another project, choose **Fork from this response** under a reply, then move the new thread. On web and desktop, **Context from** links back to the thread that supplied the side chat's context.
- **Find later**: Click the shortened question above the composer, or look under **Side chats** in thread details (web/desktop); on mobile, they are listed above the composer. Side chats are hidden from the main sidebar. On a narrow screen, switch with **Main chat** and **Side question**.
- **Bring results back**: Choose **Add to main draft** to quote a finished answer in your draft, or **Add to chat** to share a link the agent can read (or `@`-mention its title in the parent composer). External OpenCode servers cannot read the link.
- **Lifecycle**: Closing a side question keeps its unsent draft. Choose **Delete** at the top of the side chat to remove it. Deleting or archiving the parent thread deletes or archives its side chats.
