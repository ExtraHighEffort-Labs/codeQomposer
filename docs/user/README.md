---
slug: index
---

# codeQomposer User Guide

How codeQomposer works, what you need before starting, and where to find the guide for each feature. codeQomposer is a public beta for Windows x64, and an unofficial fork of T3 Code. The parts of T3 Code it does not include are [listed here](../README.md#reference-inherited-from-t3-code).

## How codeQomposer works

codeQomposer gives the coding agents already installed on your computer (or server) one interface, in the desktop app or a browser on your own network.

### Core concepts

- **Host (Environment) vs. Clients**: A codeQomposer **server** runs on the machine that holds your code and provider CLIs. The desktop app and paired browsers are **clients** connected to one or more environments.
- **codeQomposer is not a harness on its own**: It drives the agent harnesses you already have—Claude Code, Codex, DeepSeek Harness, ZCode, Grok Build, Google Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, or any [ACP](./providers-acp.md) agent. You can switch providers or models mid-thread and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder on an environment (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch threads [without a project](./thread-sidebar.md#start-without-a-project).
- **Threads & Worktrees**: Each task gets its own **thread**. Run a thread in the project's main checkout, or choose **New worktree** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per thread whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without most prompts (**Full access**).

## Prerequisites and expectations

- **Bring your own subscription or API keys**: codeQomposer does not resell tokens. You need at least **one installed, authenticated provider** on the host machine before starting a thread (Codex via ChatGPT and Google Antigravity can install and sign in directly from codeQomposer).
- **Code stays on your machine**: Your code and prompts go directly from your host machine to your chosen provider.
- **Your host must stay awake**: If the host machine sleeps or shuts down, agents pause until it wakes. [Keep awake while agents work](./diagnostics.md) helps on a desktop.
- **Git is optional but unlocks the best features**: Branching, isolated worktrees, turn diffs, and one-click PRs require a Git repository (and a signed-in host CLI or token for PRs/issues).
- **No local-model focus**: codeQomposer is designed for frontier coding agents (though OpenAI-compatible local endpoints like Ollama can be used for lightweight [text generation](./text-generation.md) like thread titles).
- **Device vs. server settings**: Appearance and saved PR views live per device; provider configs, conversation rules, worktree cleanup, and automations live on each server environment (with per-project overrides).

## Quickstart

1. **Install codeQomposer** on the machine where your agents will run ([Install codeQomposer](./install.md)).
2. **Set up at least one agent** via the [Welcome page](./welcome-page.md) or **Settings → Providers & models** (for example, `claude auth login` or `codex login`).
3. **Open or clone a project** and [start a conversation](./getting-started.md).
4. **Optional—connect another computer**: Pair it over your local network or Tailscale ([Remote access](./remote-access.md)).

---

## Documentation index

### Getting started

- [Install codeQomposer](./install.md) — Download, verify, upgrade, roll back, and provider setup.
- [Start a conversation](./getting-started.md) — A first turn and where to get help.
- [Welcome page](./welcome-page.md) — First-run setup and importing existing Claude, Codex, and Pi sessions.
- [FAQ](./faq.md) — Common questions on subscriptions, privacy, limits, and troubleshooting.
- [Threads from older T3 Code versions](./thread-migration.md) — V1 → V2 database migration and recovery backups.

### Everyday workflow

- [Working with threads](./thread-sidebar.md) — Needs you, starting threads, comparing models, sidebar organization, settling, snoozing, archiving, and side chats.
- [Messages and context](./composer.md) — Drafts, finished sites and page reviews, attachments, queueing/steering, `@` threads/projects/models, `#` PRs, `/goal`, stash, and rewind.
- [Permission modes](./permission-modes.md) — Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Changes and workspace files](./diffs.md) — Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Source control](./source-control.md) — GitHub, GitLab, Forgejo/Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Activity log](./activity-log.md) — Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md) — Parallel delegated and provider-native subagents.
- [Context in portable handoffs](./portable-handoffs.md) — How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md) — Attaching files and images when answering agent questions.
- [Terminal](./terminal.md) — Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Design a page](./design.md) — Draw a page on a canvas with an agent, then build it in the project.
- [Project knowledge and Swarm](./knowledge-and-tickets.md) — Connect Markdown notes and coordinate agents with an editable spec.
- [Preview browser](./browser.md) — Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Import browser sessions](./browser-import.md) — Copying cookies from an installed browser into the desktop preview browser.
- [Devices](./devices.md) — The Device panel (its settings page is not in codeQomposer).
- [Visual replies and MCP apps](./html-renders.md) — Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [SnapShots](./snap-shot.md) — Desktop window capture with accessibility text attached to drafts.
- [Voice input](./voice-input.md) — Environment and cloud speech-to-text dictation and transcript cleanup.
- [Prompt links](./prompt-links.md) — Prefilled draft links and thread links.

### Projects, automation & customization

- [Settings and project overrides](./project-settings.md) — Scope inheritance, project tools, pinning/archiving projects, worktree cleanup, automations, and webhooks.
- [Project configuration (`t3.json`) and actions](./t3-json.md) — Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md) — Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md) — Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Text generation models](./text-generation.md) — Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [MCP servers and skills](./tools.md) — Adding MCP servers to agent sessions and hiding skills, in `settings.json`.
- [Appearance and themes](./appearance.md) — Built-in themes, custom palettes/CSS, background images, LaTeX math, and environment themes.
- [Custom frontends on desktop](./custom-frontends.md) — Hot reload a worktree or use your own build with your existing environments.
- [Keyboard shortcuts](./keybindings.md) — Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md) — Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex](./providers-codex.md) — ChatGPT sign-in, multiple accounts, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md) — Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, OpenRouter.
- [DeepSeek Harness](./providers-deepseek.md) — In-app install, account sign-in, billing, and limits.
- [ZCode](./providers-zcode.md) — GLM Coding Plan through ZCode Desktop on Windows.
- [Grok Build](./providers-grok.md) — SDK sign-in, existing threads, MCP/plugins, and permissions.
- [Antigravity](./providers-antigravity.md) — Managed runtime, Google/Vertex sign-in methods, and skills.
- [OpenCode](./providers-opencode.md) — OpenCode 1.x/2.x, OpenCode Go, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md) — Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md) — Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Muse Code](./providers-muse.md) — Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md) — fx backends, effort, skills, and permissions.
- [ACP providers](./providers-acp.md) — ACP Registry agents and local ACP commands.

### Remote access & integrations

- [Remote access](./remote-access.md) — Machines, LAN/Tailscale pairing, desktop SSH, load balancing, linked environments, and moving a thread to another machine.
- [Outside agents](./outside-agents.md) — Connecting Claude Code, Codex, or bots to codeQomposer over MCP.
- [Secrets](./secrets.md) — 1Password CLI references and private in-thread agent secret cards.
- [1Password service account](./secrets-1password-service-account.md) — Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md) — Headless 1Password setup with a Connect server.

### Operations & monitoring

- [Updating codeQomposer](./updating.md) — Installing a new build, continuing conversations after restarts, and provider updates.
- [Usage and limits](./usage.md) — Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Maintenance, power, and diagnostics](./diagnostics.md) — Background activity profiles, keep awake, machine warnings, and the Diagnostics page.
- [Product usage data and diagnostics](./telemetry.md) — What codeQomposer sends and OTLP export.
- [Managed policy](./managed-policy.md) — Machine-wide configuration via JSON, macOS profiles, and Windows GPO/registry.
- [Open source licenses](./open-source-licenses.md) — Viewing third-party license notices in the app.

### Not in the Windows beta

These describe features that the beta does not include, and are kept for reference: [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) · [Guest links](./guest-links.md) · [Mobile notifications](./mobile-notifications.md) · [Home Screen widgets](./home-screen-widgets.md) · [Default browser](./default-browser.md) · [Background service](./background-service.md) · [CLI reference (`t3`)](./cli.md) · [Triage an issue](./triage.md)
