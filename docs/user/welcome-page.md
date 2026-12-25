# Welcome page

The Welcome page runs on a fresh local installation to help you verify an agent, optionally and import existing projects and conversations. Only one ready agent is required to start.

- Reopen it anytime from **Settings → About → Welcome page → Open Welcome**.
- To import more projects later, open **Settings → Workspace → Import projects and their threads**. It scans the environment shown there and opens the full project list; pick another environment in Settings to import from it.

## Agents

Claude Code, Codex, DeepSeek Harness, ZCode, and Antigravity are always listed first. Other agents on the computer follow (ready ones on top), then **Add more agents** for everything else.

**Set up** opens one agent and walks you through numbered steps. Only one agent is open at a time.

1. **Install**: Installs the official CLI with the vendor's own installer. **Show command** shows what runs. Skipped when the CLI is already installed.
2. **Sign in**: Press **Open** to open the vendor's sign-in page in a new tab. Nothing opens until you press it.
3. **Paste the code**: When the page shows a code, paste it and press **Finish**. On the same computer the page finishes the sign-in by itself, so there is no third step.

Codex on another device shows a code instead: copy it, then enter it on the page that **Open** shows. **Other ways to sign in** lists other methods, such as an API key, and a terminal. **Cancel** stops the agent's install or sign-in.

- **Codex**: **Set up** first offers **Continue with ChatGPT** or your Codex CLI (**Install Codex CLI**, or **Use existing CLI** when it is installed).
- **DeepSeek Harness and ZCode**: codeQomposer downloads these itself. Each row says what gets installed and how big it is, and **Set up** turns the agent on, installs it and signs in. See [DeepSeek Harness](./providers-deepseek.md) and [ZCode](./providers-zcode.md).
- **Turn on**: Enables a disabled provider and checks its install and sign-in status.
- **Set up all**: Installs every listed agent that is not ready at the same time, then opens them one by one. When one is ready, the next one opens. DeepSeek Harness and ZCode join only once they are installed.
- **Older servers**: When the computer cannot install or sign in for you, the step opens a terminal with the command typed in.
- **Outdated or other agents**: **Update** or selecting the agent opens its page in **Settings → Providers & models**. **Browse** opens the ACP Registry.
- **From a chat**: When an agent is not installed or not signed in, its banner offers **Set up**, which opens this page with that agent's setup started.

Click **Start** once at least one agent is ready, or **Start without an agent** to enter the app immediately (checked projects still import).

## Phone

> **Not in the Windows beta:** there is no phone app and no T3 Connect, so the Welcome page leaves this step out. To use another computer, pair it with a code from **Settings → Connections → Sharing and access**.

## Projects and conversation import

codeQomposer scans directories used by Claude Code, Codex, and Pi (turn on Pi under **Add more agents** to include Pi sessions).

- Git repositories active in the last 30 days with at least three conversations are pre-selected (excluding already-added projects, Codex scratch directories, and `Downloads`). Use **Review all** to customize the selection.
- Conversations active in the last 30 days are imported so you can continue them in codeQomposer.
- A selected folder missing from the latest scan is listed as no longer available and is not imported. Restore it and select **Scan again**, or uncheck it. Folders that are missing or could not be imported stay selected for the next time you open the page.

### Import limits

Conversation import is best-effort:

- Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments.
- Skips malformed/empty sessions, files over 4 GiB, sessions over 32 MiB of kept text/metadata, or sessions with over 100,000 records.
- Each import pass reads up to 100 conversations and 4 GiB per project. Reopen the Welcome page and select the project in **Review all** to continue importing a larger batch; already-imported conversations are skipped.
