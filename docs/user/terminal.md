# Terminal

codeQomposer includes integrated terminals running on the environment's host machine, with persistent scrollback across reconnects.

## Work from a conversation

Open the terminal from the conversation toolbar or choose **Open terminal here** from the branch menu. Expand it for more room or dock it to keep the conversation in view. Hiding the drawer keeps the shell running. Closing a session stops its process and clears that session's history.

- **Command field**: Use it for one line at a time. For interactive programs and password prompts, type directly in the terminal.
- **Find in output**: Searches a snapshot of the retained text. Select lines and choose **Add to chat** to attach them to your draft.
- **Follow agent** (beside chat): Shows recent commands and their output. Switch back to your own session to run a command yourself.
- **After a failed command**: **Show output** opens its recorded result without running it again. **Fix with agent** lets you edit a request before adding it to chat. **Rerun** shows the command and working directory before **Run command**. Close the card in chat with its X. To bring it back later, open the reply's activity, expand the failed command and choose **Show card in chat**. Closed cards are remembered on this device only.
- **Project tools**: Lists scripts and the servers available to this thread. On desktop, a remote server can also offer port forwarding. Stopping a forward leaves the server running.

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the codeQomposer server's environment to an executable name or full path (no quotes or arguments) to override the platform default shell for new terminals. This does not affect agent commands or project setup/settle scripts.

Example for Git Bash on Windows (PowerShell, then fully quit and reopen codeQomposer):

```powershell
[Environment]::SetEnvironmentVariable('T3CODE_TERMINAL_SHELL', 'C:\Program Files\Git\bin\bash.exe', 'User')
```

> Note: Use `bin\bash.exe`, not `git-bash.exe`. Remove with `$null` to restore the default.

## Links that open a browser

When a command in a terminal on a Linux host opens a web page, such as `gh auth login --web` or a dev server's `--open`:

- **Desktop app on that host**: the page follows **Open links in** (**Settings → Workspace → Browser**), which picks your default browser (the default) or a new tab in the thread's built-in browser.
- **Other hosts**, such as a server started with `t3` on a headless or remote machine: the page opens as a new tab in the thread's built-in browser, so you see it on web and mobile.

Pages that aren't `http` or `https`, such as local files, open in the host's default browser. codeQomposer also prints the URL in the terminal, unless the command hides that output, so you can open it yourself if no page appears.

A `BROWSER` you set is kept, even an empty one. You can set it in your shell profile, in the environment that launches codeQomposer, or in a provider instance's environment. If a provider instance removes `BROWSER`, it stays removed. Not available on Windows or macOS, or when the codeQomposer data folder path has spaces or quotes. There, commands open pages as before.

## Scrollback and navigation

Each terminal retains up to **5,000 lines** and **8 MiB** of scrollback on the server.

| Action                     | macOS                              | Windows / Linux                              |
| -------------------------- | ---------------------------------- | -------------------------------------------- |
| Scroll page up/down        | `Shift+PageUp` / `Shift+PageDown`  | `Shift+PageUp` / `Shift+PageDown`            |
| Jump to start / latest     | `Cmd+Shift+Home` / `Cmd+Shift+End` | `Ctrl+Shift+Home` / `Ctrl+Shift+End`         |
| Select all retained output | `Cmd+A`                            | `Ctrl+Shift+A` (`Ctrl+A` stays shell home)   |
| Paste                      | `Cmd+V`                            | `Ctrl+V` on Windows, `Ctrl+Shift+V` on Linux |
| Next / previous terminal   | `Cmd+Shift+]` / `Cmd+Shift+[`      | `Ctrl+Alt+]` / `Ctrl+Alt+[`                  |

On iOS/iPadOS, long-press the terminal to paste or choose **Select Text**.

## fish shell

codeQomposer launches `fish` with `no-query-term` to avoid startup delays, which overrides universal `fish_features`. To keep custom flags or re-enable `query-term`, export `fish_features` in the environment that launches codeQomposer.
