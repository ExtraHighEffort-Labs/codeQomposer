# Install codeQomposer

codeQomposer is a public beta for **Windows x64**. It is an unofficial fork of
T3 Code that runs coding agents on your computer.

## Requirements

- Windows 10 or 11, x64, with your normal (non-administrator) user account.
- At least one agent CLI installed and signed in, such as Codex or Claude Code. You can install
  codeQomposer first and set up an agent afterwards. See [Providers](#providers).
- Git, and a repository to work in, for branches, worktrees and diffs.

**Upgrading?** [Back up your profile](#upgrade-from-an-earlier-build) before running Setup or restarting to update.

## Download and verify

1. Open the [0.2.3 Windows beta](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/tag/v0.2.3).
2. Download its `codeQomposer-Setup-…-x64.exe` and `SHA256SUMS.txt` into the **same folder**. Keep
   the original filenames. For example, to download 0.2.3 with the GitHub CLI, run

   ```powershell
   gh release download v0.2.3 -R ExtraHighEffort-Labs/codeQomposer -p codeQomposer-Setup-0.2.3-x64.exe -p SHA256SUMS.txt
   ```

3. Compare the installer's SHA-256 with its line in `SHA256SUMS.txt`. Substitute the filename of
   your download in the following example.

   ```powershell
   Get-FileHash -Algorithm SHA256 .\codeQomposer-Setup-0.2.3-x64.exe
   Get-Content .\SHA256SUMS.txt
   ```

   Do not run an installer whose hash differs.

The installer is not code-signed. Windows SmartScreen may warn about an unknown publisher or an
unrecognized download, and your organization's policy may block it. A matching checksum shows that
your download is the file listed in the release. It does not prove who published it, and it does not
replace your organization's software policy.

## Install and open

Quit any running copy and run Setup as your normal Windows user. Review the folder, space and
shortcuts before choosing **Install**. The default folder is
`%LOCALAPPDATA%\Programs\codeQomposer`. Upgrades keep the existing folder. Open
**Start → codeQomposer** if you kept the Start shortcut, or run **codeQomposer.exe**
in that folder.

Welcome offers to reopen your last conversation or start fresh. Starting fresh opens a new
draft and keeps earlier conversations. Choose a connected agent or sign in using your existing
subscription. Reopening a conversation preserves its model and unsent draft. Nothing sends
automatically. To open or clone a repository, use **Settings → About → All setup options**.
[Start a conversation](./getting-started.md) continues from there.

## Upgrade from an earlier build

**Before updating to 0.2.3**, finish active work and quit codeQomposer. Back up
both `%USERPROFILE%\.codeqomposer` and `%APPDATA%\codeqomposer` together. Use your
actual folders if you changed the defaults. Tracking revisions to handoffs changes
the local database. You cannot roll back to 0.2.2 in the app.

If you have 0.2.2 with **App updates** enabled, reopen the app after your backup
and [update from Settings](./updating.md#update-from-the-app). For a manual
installation, [verify Setup](#download-and-verify) and run it with the app closed.

**Before 0.1.0**, the default folders were `%USERPROFILE%\.myharness-preview` and
`%APPDATA%\myharness-preview`. Back up both and install manually. Allow space for a
second copy. On the first launch with
default paths, Windows builds copy the previous home and browser profile into the
[new folders](#where-codeqomposer-keeps-your-data). The original files stay in place.
Open a saved conversation and check your connections. Keep project and worktree folders
in their original locations. Git and your saved conversations still use those paths.
Changes made in the old app after the copy do not sync to the new one.

If the copy stops, close both apps and reopen codeQomposer to retry. If it says the
folders do not match, keep both sets of folders intact. Restore the home and browser
profile together from the same backup on the same Windows account, or contact support
before proceeding. Replacing just one folder can make saved connections unreadable.

If you set `--home-dir`, `T3CODE_HOME`, `--user-data-dir` or `T3CODE_DESKTOP_USER_DATA_DIR`,
keep using your custom launch settings. The automatic migration is for default profiles only.

For subsequent releases, [update from the app](./updating.md#update-from-the-app)
or open **Settings → About → Review update** to review a downloaded installer.

## Roll back to the previous build

**0.2.3 cannot roll back to 0.2.2 in the app.** Keep the pre-upgrade backup. Avoid opening
a migrated profile in an older build.

For compatible releases, open **Settings → About → Roll back** to review a previous installer saved on this PC.
The app checks the installer again and requires matching database migrations.
Installers from before 0.1.0 cannot be used for in-app rollback.
If the review is blocked, keep the current build. **Restart and roll back** changes the app
version. Your conversations, project files and Git history stay in place.

## When this computer's server cannot start

If codeQomposer's own server fails to start, a recovery window explains why and links to the
releases page. It also says how many saved connections to other computers can still work and
whether a link is waiting. To count them, it loads your saved connections as a normal start does,
which decrypts them, sign-in details included, with your Windows account; only the count is shown.
**Open saved connections** lets you work on other computers while this computer's server is down.
Saved connections use their own credentials, and waiting links open there.

After repeated failures, codeQomposer pauses automatic restarts. Check the reason in the recovery
window, correct the problem, then choose **Try again** when available. Once the server is ready,
you can keep working or choose **Reload**. If the reason is a database from a newer or different
build, retrying does not help: use the build that last wrote to it, or install a newer one. Check for a [draft save warning](composer.md#return-to-unfinished-work)
before reloading.

## Where codeQomposer keeps your data

| What                             | Where                                                    |
| -------------------------------- | -------------------------------------------------------- |
| The application                  | `%LOCALAPPDATA%\Programs\codeQomposer`                   |
| Conversations and settings       | `%USERPROFILE%\.codeqomposer`                            |
| Window state and browser storage | `%APPDATA%\codeqomposer`                                 |
| Your repositories                | Where they already are; codeQomposer opens them in place |

Setup registers `codeqomposer://` for your Windows user. A thread link that
an agent in another app receives, such as `codeqomposer://threads/<environment>/<thread>`, opens that
conversation here, even before the first launch, and also while codeQomposer's own server is still
starting or has stopped. Upgrades and rollbacks keep these links. A link to a server you have not
added, to a conversation that no longer exists or could not be loaded, or a link that is incomplete
or cannot be read at all, says so and offers a way on. A link that names only the conversation, such
as `codeqomposer://threads/<thread>`, opens a page that waits until your servers have listed their
conversations. It then opens the one that has it, with the link's prompt; lets you choose when several
have it; says so when only a server that is not connected lists it; and offers a new conversation with
the prompt when none has it. Uninstalling **codeQomposer** from **Settings → Apps** removes the
application and its link schemes and keeps your data folders.

## Command line

> **Not in the Windows beta:** codeQomposer publishes no command-line download, install script or
> package, and adds no `t3` command to your PATH. The app keeps a private copy for its own use, such as
> letting an agent investigate a problem.

T3 Code's download pages, install scripts and package-manager packages, including `npx t3`, install a
different product. Do not use them for codeQomposer.

### Open a project

In Welcome, enter the repository path under **Repository folder** or use **Browse folders**, then
choose **Open repository**. Later, use **Add project → Local folder**, or drag a folder from
Explorer onto the sidebar.

## Mobile app

Use the [web app on your phone](./remote-access.md#install-the-web-app-on-your-phone) over a
private HTTPS connection to your Windows computer. The host runs the agents and keeps your projects.
There is no separate codeQomposer download in the iOS or Android app stores.

## Providers

Open **Settings → Providers & models**, select the machine and turn on the agent you want. When signing
in opens a terminal, review the command and press Enter. You can also sign in directly on the computer
that runs the provider: installation and sign-in always happen on that machine.

| Provider             | Install and authenticate                                                                                                                                                        | Guide                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Codex**            | Choose **Set up** on the Welcome page to continue with ChatGPT or install [Codex CLI](https://developers.openai.com/codex/cli) and sign in, or run `codex login --device-auth`. | [Codex](./providers-codex.md)               |
| **Claude**           | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`.                                         | [Claude](./providers-claude.md)             |
| **DeepSeek Harness** | **Set up** on the Welcome page installs it (about 900 MB on disk) and signs in with your DeepSeek account.                                                                      | [DeepSeek Harness](./providers-deepseek.md) |
| **ZCode**            | **Set up** on the Welcome page installs it, and ZCode Desktop if it is missing, then opens ZCode Desktop to sign in. Windows x64 only.                                          | [ZCode](./providers-zcode.md)               |
| **Grok Build**       | Turn on Grok Build and choose **Sign in**, or set `CURSOR_API_KEY`.                                                                                                             | [Grok Build](./providers-grok.md)           |
| **Antigravity**      | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                                                         | [Antigravity](./providers-antigravity.md)   |
| **OpenCode**         | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                                                          | [OpenCode](./providers-opencode.md)         |
| **Kiro**             | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                                                        | [Kiro](./providers-kiro.md)                 |
| **Pi**               | Install [Pi](./providers-pi.md) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                                                        | [Pi](./providers-pi.md)                     |
| **Muse Code**        | Install [Muse Code](https://dev.meta.ai/docs/muse-code), then choose **Sign in to Muse Code** or run `muse login`.                                                              | [Muse Code](./providers-muse.md)            |
| **fx**               | Install [fx](https://fx.sh) and run `fx login`.                                                                                                                                 | [fx](./providers-fx.md)                     |
| **ACP Registry**     | Choose **Settings → Providers & models → Add provider → Show more** to add GitHub Copilot and other agents.                                                                     | [ACP](./providers-acp.md)                   |

Provider CLIs must be on your `PATH`. If codeQomposer cannot find one, set its **Binary path** in
provider settings. Add another provider instance for a separate account or configuration;
values marked sensitive are not shown again after saving.

The model picker lists accounts by nickname, such as Work or Personal, and never shows an email
address. To change a nickname, open the provider and edit **Display name** under **Account settings**.

To undo an incomplete setup, open the provider in **Settings → Providers & models**.
Choose **Remove** for an added provider or **Remove setup** for a built-in one.
Confirm the provider and machine. Removing setup clears its configuration and turns it off.
Existing chats and external accounts stay intact.

### Provider check timeouts

If an agent works in its CLI but codeQomposer reports a timeout while checking it, give the checks more
time. Quit codeQomposer, set the variable for your user, and start it again:

```powershell
[Environment]::SetEnvironmentVariable("T3CODE_CODEX_PROBE_TIMEOUT_MS", "60000", "User")
[Environment]::SetEnvironmentVariable("T3CODE_CLAUDE_PROBE_TIMEOUT_MS", "60000", "User")
```

| Provider         | Environment variable                       |
| ---------------- | ------------------------------------------ |
| Codex            | `T3CODE_CODEX_PROBE_TIMEOUT_MS`            |
| Claude           | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`           |
| DeepSeek Harness | `T3CODE_DEEPSEEK_HARNESS_PROBE_TIMEOUT_MS` |
| ZCode            | `T3CODE_ZCODE_PROBE_TIMEOUT_MS`            |
| Grok Build       | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`           |
| Antigravity      | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`      |
| Kiro             | `T3CODE_KIRO_PROBE_TIMEOUT_MS`             |
| fx               | `T3CODE_FX_PROBE_TIMEOUT_MS`               |
| Pi               | `T3CODE_PI_PROBE_TIMEOUT_MS`               |
| Muse Code        | `T3CODE_MUSE_PROBE_TIMEOUT_MS`             |
| OpenCode         | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`         |
| ACP Registry     | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS`     |

Values are whole milliseconds. Longer deadlines also take longer to report a stalled check. The
variable names keep their upstream `T3CODE_` prefix for compatibility.

## Next steps

- [Start a conversation](./getting-started.md)
- [User guide index](./README.md)
- [Permission modes](./permission-modes.md)
- [Windows builds and building from source](../operations/codeqomposer-windows.md)
