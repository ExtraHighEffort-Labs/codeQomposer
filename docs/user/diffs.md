# Diffs and workspace files

Inspect changes, browse or edit workspace files, and send line-specific feedback directly to your agent without leaving the thread.

## Changes pane

Open **Changes** beside a conversation (web and desktop) and choose a source from the source picker. To see what one reply changed, choose that reply there or open **Changes** from it:

- **Turn changes**: Files edited, committed, or conflict-resolved by a specific turn (excludes unrelated files brought in by `git pull`/`merge`/`rebase`).
- **Uncommitted**: Current working-tree changes.
- **Changes**: Full branch comparison against your base branch.
- **Commits**: Inspect up to the newest 100 local commits individually.

In [multi-repo projects](./multi-repo-projects.md), use the repository picker beside the source picker to filter by repository.

- **Find in diff**: Click into a diff and press `mod+f` to search across all loaded files (automatically unfolds matching files; `Enter` / `Shift+Enter` navigates matches).

## Workspace files

Open files from agent file links, the file picker, or the Changes pane to read or edit them beside the conversation (editing over a remote connection requires `filesystem:write`).

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app and environment run on the same machine. If a remote file exceeds the preview download limit, select **Load anyway**.
- Files outside the workspace open read-only.
- Edits save on their own. If an agent changes the same file while you edit it, codeQomposer keeps both texts and asks which one to use.

### Save an edit

Open a file in **Files** and choose **Edit** to change it. **Review** shows your changes, and **Save** writes them to the selected machine. If another editor changed the file meanwhile, copy your pending edit before discarding it to reload the latest contents. A host without revision checks allows viewing only. Save or discard before closing the app.

## Inline review comments

Select lines in any diff or workspace file to leave a review comment. In **Files**, selecting line numbers adds a note to your draft. Comments attach to your composer as inline context chips so you can collect feedback across multiple files and send it to the agent in one message.

To stage files and commit, see [Commit a reviewed selection](./source-control.md#commit-a-reviewed-selection).

## Diff settings

Configure defaults in **Settings → Source Control → Diffs**:

- **Diff layout**: Unified (stacked) or split (side-by-side).
- **Diff colors**: Standard or colorblind-friendly palettes.
- **Hide whitespace changes**: Ignore whitespace-only edits.
- **Files in a diff**: Expanded or collapsed by default.
- **Open changes and pull requests automatically**: Automatically open relevant panels when turns finish.
- **Open pull requests in codeQomposer**: Open PR and local commit links inside codeQomposer instead of an external browser (`Cmd/Ctrl+Click` always opens in your external browser).
