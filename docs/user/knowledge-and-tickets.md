# Project knowledge and Swarm

## Connect Markdown notes

Every new project gets a private Markdown vault on its machine. Open **Knowledge** beside the chat to start using it. Obsidian `[[wikilinks]]` work without installing Obsidian.

In **Settings → Knowledge**, select the project and choose **Import from Obsidian or Markdown** for a one-time copy. Existing notes are skipped. Editing an imported note leaves the source file alone.

To keep using the original files, choose **Link external vault**, then **Map folder** under the project. Share only the folders its agents should see. **Allow writes** lets approved changes reach those files. Use **Capture here** to pick a writable folder for new notes. Projects previously set up with read-only folders keep that restriction until you enable the built-in vault or allow writes.

Open **Knowledge** beside the chat to browse, pin or attach notes. **Always read** includes a note in project context. The map budget limits the index of available notes. Pinned text, search results and attached passages consume additional context. Check **Project overview → Agent Setup** for estimated costs.

Review the note chips above the composer before sending. Click a chip to read the note, remove it to leave it out of that message, or use **@note** to add one. Removing a chip leaves its project mapping in place. Agents working on this project can still search those folders. Remove the mapping to withdraw access through Knowledge. This cannot recall text already sent to a provider.

### Choose how agents save notes

| Policy             | New notes            | Changes to existing notes     |
| ------------------ | -------------------- | ----------------------------- |
| Strict             | Review before saving | Review before saving          |
| Balanced (default) | Save with Undo       | Review the diff before saving |
| Auto               | Save with Undo       | Save with Undo                |

In Design, agents can capture new notes in the built-in vault only. If a note changed after a proposal, review the latest copy before trying again. Use **Save to Knowledge** to record decisions after a Swarm run, settlement or a linked merge.

## Split work with Swarm

Choose **Swarm** in the composer and describe the outcome, constraints and checks. You can also start a message in Code with “swarm this” or “split this across three subagents” and describe the work in the same message. The conversation stays in the same thread.

**Auto-dispatch** starts the first available tasks when the lead writes the spec. These agents use your configured providers and can consume additional quota. To review the plan before workers start, select **Pause after spec** or write “Swarm this, pause after spec.” The lead can still draft the plan. Choose **Dispatch tasks** when you’re ready for workers to start.

- Open **Spec** to edit the current revision. Choose **Save & sync to tasks**. Work that relied on an older revision needs a fresh review. For a paused plan, choose **Dispatch tasks** when ready.
- Open **Swarm** and choose a card to see the conversation, checklist and diff. **Steer** sends your message to the worker and copies the lead. The lead can answer questions, coordinate other tasks and request up to two fix rounds per task. A blocked task shows **Needs you**.
- Worktrees isolate changes by default. Shared tasks use the lead's checkout. Review Design tasks in the canvas and implement the approved design before verification. For isolated code, integrate the worker's commits into the lead branch. A squash or cherry-pick can leave the original commit outside its history, so verification may still be blocked.
- Once every task is verified against the current spec, review the project changes. Choose the branch's push or pull request action when ready. Verification by itself does not publish anything.
