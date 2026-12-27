# FAQ

codeQomposer is a public beta for Windows x64, and an unofficial fork of T3 Code. T3 Tools Inc. does not support it, so report problems with [**Report an issue**](./triage.md#report-it-yourself) or in [codeQomposer's issues](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues).

## Is codeQomposer a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. codeQomposer drives those harnesses through one interface; it does not work without at least one installed agent.

Bring your own: Claude Code, Codex, DeepSeek Harness, ZCode, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers).

## Can I use codeQomposer with my Claude Code subscription?

Yes.

## How much does codeQomposer cost?

codeQomposer charges nothing and does not sell model access. You pay your own model and agent providers.

## Can I fork or redistribute codeQomposer?

You can fork and redistribute the source code under the [MIT License](../../LICENSE). The license covers source code only. The T3 Code name, wordmark, logos and icons belong to T3 Tools Inc., and a public fork must use its own branding and clearly say that it is unofficial. See [TRADEMARK.md](../../TRADEMARK.md).

## How do I use codeQomposer remotely?

Your agents run wherever the codeQomposer server runs. Pair a browser or another desktop app over your local network or Tailscale. See [Remote access](./remote-access.md). T3 Connect and a hosted web app are not part of the Windows beta.

## Is there a phone app?

No. The phone apps in app stores belong to T3 Code. See [Mobile app](./install.md#mobile-app).

## Will I get banned for using my subscription?

codeQomposer runs your agents with your own sign-in. We cannot speak for a provider or promise how it applies its terms, so check the terms of each provider you use.

## Can I add a bunch of accounts for one provider?

codeQomposer has no automatic multi-account switcher, to avoid putting your accounts at risk under provider terms, and it never switches accounts for you. Adding a separate work or personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed outside the app, for example with [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), codeQomposer can show pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers & models** with its own keys and endpoint under **Environment** (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Where does my code go?

Your code stays on your machine, and prompts and the context an agent reads go to the provider you choose. codeQomposer has no receiver for product usage data, and telemetry is off. See [Product usage data](./telemetry.md).

## Worktrees are eating my disk. How do I clean them up?

Turn on the rules you want in **Settings → Workspace → Worktrees → Worktree cleanup**, or run **Delete now** in **Settings → Advanced → Maintenance and storage**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes. Choose an environment to transcribe on. The transcript goes into your draft for review. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

The beta is for Windows x64 only.

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Binary path** under the provider's **Runtime** in **Settings → Providers & models** if needed.
