# codeQomposer docs

codeQomposer is a public beta for Windows x64, and an unofficial fork of T3 Code. Start here:

- [Install, upgrade and roll back](./user/install.md)
- [Start a conversation](./user/myharness-getting-started.md)
- [Updating codeQomposer](./user/updating.md)
- [Windows builds and building from source](./operations/myharness-windows-preview.md)

## Reference inherited from T3 Code

codeQomposer is a fork of T3 Code, and these pages describe the shared workspace: messages, threads,
Git, terminals, providers and settings. Where one names T3 Code, it means T3 Code itself, such as
its hosted services and phone apps. The Windows beta does **not** include T3 Connect and its relay,
hosted sign-in, the hosted web app, guest links, phone apps and widgets, mobile notifications, the
background service, command-line installs, SSH or WSL remote runtimes, or automatic updates. Pages
about those features are kept for reference only.

Names that existing files and tools rely on stay the same, such as `T3CODE_` variables, `t3.json` and
`t3_` tools. Where a page gives a path under `~/.t3`, the installed app uses
`%USERPROFILE%\.myharness-preview`. Commands that start with `t3` belong to a command-line tool
that [codeQomposer does not install](./user/install.md#command-line).

The **[User guide and index](./user/README.md)** explains how codeQomposer works and links every guide.

### Essentials

- [Working with threads](./user/thread-sidebar.md) · [Messages and context](./user/composer.md) · [Permission modes](./user/permission-modes.md) · [FAQ](./user/faq.md)
- [Changes and workspace files](./user/diffs.md) · [Source control](./user/source-control.md) · [Subagents and delegation](./user/subagents.md)
- [Settings and project overrides](./user/project-settings.md) · [Project config (`t3.json`)](./user/t3-json.md) · [Projects with several repositories](./user/multi-repo-projects.md) · [Welcome page](./user/welcome-page.md)

### Workspace tools & automation

- [Preview browser](./user/browser.md) ([import sessions](./user/browser-import.md)) · [Devices](./user/devices.md) (the Device panel only; its settings page is not in codeQomposer)
- [Terminal](./user/terminal.md) · [Visual replies & MCP apps](./user/html-renders.md) · [SnapShots](./user/snap-shot.md) · [Voice input](./user/voice-input.md)
- [Workflows](./user/workflows.md) · [Text generation models](./user/text-generation.md) · [Prompt links](./user/prompt-links.md) · [MCP servers and skills](./user/tools.md)
- [Activity log](./user/activity-log.md) · [Appearance and themes](./user/appearance.md) · [Keyboard shortcuts](./user/keybindings.md) · [Keyboard focus](./user/keyboard-focus.md)

### Remote access, security & operations

- [Remote access](./user/remote-access.md) (local network and Tailscale pairing; T3 Connect does not work) · [Outside agents (MCP)](./user/outside-agents.md)
- [Secrets](./user/secrets.md) ([1Password service account](./user/secrets-1password-service-account.md) · [1Password Connect](./user/secrets-1password-connect.md)) · [Managed policy](./user/managed-policy.md)
- [Usage and limits](./user/usage.md) · [Maintenance & diagnostics](./user/diagnostics.md) · [Product usage data](./user/telemetry.md)
- [V1 migration](./user/thread-migration.md) · [Portable handoffs](./user/portable-handoffs.md) · [Question attachments](./user/question-attachments.md) · [Open source licenses](./user/open-source-licenses.md)

### Providers

[Codex](./user/providers-codex.md) · [Claude](./user/providers-claude.md) · [DeepSeek Harness](./user/providers-deepseek.md) · [ZCode](./user/providers-zcode.md) · [Grok Build](./user/providers-grok.md) · [Antigravity](./user/providers-antigravity.md) · [OpenCode](./user/providers-opencode.md) · [Kiro](./user/providers-kiro.md) · [Pi](./user/providers-pi.md) · [Muse Code](./user/providers-muse.md) · [fx](./user/providers-fx.md) · [ACP providers](./user/providers-acp.md)

### Not in the Windows beta, kept for reference

[Guest links](./user/guest-links.md) · [T3 Connect troubleshooting](./user/t3-connect-troubleshooting.md) · [Mobile notifications](./user/mobile-notifications.md) · [Home Screen widgets](./user/home-screen-widgets.md) · [Running in the background](./user/background-service.md) · [Default browser](./user/default-browser.md) · [CLI reference (`t3`)](./user/cli.md) · [Triage an issue](./user/triage.md)

---

## Working on the code

Start with the [development runbook](./operations/00_development.md),
[contribution policy](../CONTRIBUTING.md), and [trademark policy](../TRADEMARK.md).

Internal docs preserve architectural decisions, trust boundaries, conventions, and cross-cutting
traps that the source alone does not explain. Most code changes do not need an internal
documentation update. Follow the [documentation rules](../AGENTS.md#documentation) before adding
anything.

### Internals (in reading order)

- [00 · Glossary](./internals/00_glossary.md)
- [01 · Architecture](./internals/01_architecture.md)
- [02 · Effect services](./internals/02_effect-services.md)
- [03 · Providers](./internals/03_providers.md)
- [04 · Environment auth](./internals/04_environment-auth.md)
- [05 · Remote environments](./internals/05_remote.md)
- [06 · T3 Connect](./internals/06_t3-connect.md)
- [07 · Server updates](./internals/07_server-updates.md)
- [08 · Product analytics](./internals/08_product-analytics.md)
- [09 · Connection runtime](./internals/09_connection-runtime.md)
- [10 · Web UI](./internals/10_web-ui.md)
- [14 · Translating the UI (i18n)](./internals/14_i18n.md)
- [15 · Testing](./internals/15_testing.md)
- [16 · Performance regression checks](./internals/16_performance-regressions.md)
- [17 · Scripts](./internals/17_scripts.md)

### Runbooks

- [00 · Development and local builds](./operations/00_development.md)
- [04 · Observability](./operations/04_observability.md)
- [Windows builds and releases](./operations/myharness-windows-preview.md)
