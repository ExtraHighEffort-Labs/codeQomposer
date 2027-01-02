<p align="center">
  <img src="./.github/readme/social.png" alt="Effort, a smiling computer in a pink bow tie, points a baton at three windows for code, a question and a completed task. Three chats. One needs you." />
</p>

<h1 align="center">codeQomposer</h1>

<p align="center"><strong>Unofficial fork of T3 Code. Not affiliated with, endorsed by, or maintained by T3 Tools Inc.</strong></p>

**Five agents. As easy as one.** Bring your developer, designer and reviewer into [Studio Room](./docs/user/knowledge-and-tickets.md#talk-to-the-team-in-studio-room). Ask the whole team a question or mention one role. Open a teammate's ongoing chat to pick up the work, then return to the room.

[Windows x64 beta 0.2.3](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/tag/v0.2.3) · [Tester guide](./TESTING.md) · [Give feedback](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new/choose) · [ExtraHighEffort Labs](https://extrahigheffort-labs.github.io/)

codeQomposer is a desktop workspace for the coding agents you already subscribe to. It drives the agent tools installed and signed in on your computer, such as Codex or Claude Code. You bring your own subscription or API key. codeQomposer does not sell model access, and opening a screen never sends a model request.

Open a project, choose an agent and describe the change you want. Follow the work in chat, inspect the diff and open a preview alongside the conversation. You can steer a running agent or queue a follow-up without leaving the thread.

- **Needs you** gathers questions and approvals next to your projects and **PRs & Issues** in the sidebar. Press **Ctrl+B** to toggle it, or **Ctrl+K** to find Library and Automations.
- Attach a screenshot in Team Chat and choose who should answer. Revise a handoff to update the same request.
- [Continue on your phone](./docs/user/remote-access.md#install-the-web-app-on-your-phone) while your Windows computer stays on.
- [Project roles](./docs/user/knowledge-and-tickets.md#give-a-project-its-own-team) keep an editable memory and an ongoing chat. Review agent-proposed handoffs before choosing **Approve & send**.
- [Swarm](./docs/user/knowledge-and-tickets.md#split-work-with-swarm) lets you revise a plan, inspect evidence and merge eligible worktrees into the lead branch for final verification.
- [Saved designs](./docs/user/knowledge-and-tickets.md#find-saved-designs) let a teammate implement one version while you keep editing the original.
- Diffs, a file editor, a terminal and a preview browser beside the chat.
- Git worktrees, so several agents can work on one repository in parallel.
- Pull requests and issues, subagents, scheduled tasks and usage limits.
- Access from another device on your own network or over Tailscale.

Adapters exist for Codex, Claude Code, DeepSeek Harness, ZCode, Grok Build, Antigravity, OpenCode, Kiro, Pi, Muse Code, fx and ACP agents. Each has its own requirements, described in the [provider guides](./docs/README.md#providers).

## Status

**Windows x64 public beta 0.2.3.** Expect bugs, and [report them](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new/choose).

The beta does not include:

- Mac or Linux builds;
- native iOS or Android apps or Home Screen widgets;
- SSH or WSL remote runtimes, which need a published command-line build;
- the `t3` command-line tool, package-manager installs or a background service;
- T3 Connect, hosted sign-in, a hosted web app or any other relay service.

## Install

**Back up before upgrading.** Quit the app and [save both profile folders together](./docs/user/install.md#upgrade-from-an-earlier-build). Version 0.2.3 changes how the database tracks revisions to handoffs. In-app rollback to 0.2.2 is unavailable.

1. Open the [0.2.3 release](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/tag/v0.2.3).
2. Download `codeQomposer-Setup-0.2.3-x64.exe` and `SHA256SUMS.txt` into the same folder.
3. Check that the installer matches the checksum file before you run it. The two hashes must be the same.

   ```powershell
   Get-FileHash -Algorithm SHA256 .\codeQomposer-Setup-0.2.3-x64.exe
   Get-Content .\SHA256SUMS.txt
   ```

4. Run the setup as your normal Windows user, then open **Start → codeQomposer**.
5. Check the permission selector before your first prompt. It may start at **Auto**, or at **Full access** in older versions. Choose **Supervised** to be asked before commands and file changes. What an agent asks about depends on its provider; see [permission modes](./docs/user/permission-modes.md).

**The installer is not code-signed.** Windows SmartScreen may warn about an unknown publisher or an unrecognized app, and an organization's policy may block it. A matching checksum shows that your download is the file listed in the release. It does not prove who published it.

**Already using 0.2.2?** Once you have a backup, open **Settings → General → Updates**. With **App updates** enabled, [download the signed update](./docs/user/updating.md#update-from-the-app) and choose **Restart to update** when your work is saved. For builds before 0.1.0, follow the [manual migration steps](./docs/user/install.md#upgrade-from-an-earlier-build).

Enable **Studio Room** in **Settings → Features** and choose **Studio · Team chat** under a project. If you connect over a LAN, [check the port](./docs/user/remote-access.md#pair-over-a-lan-or-private-network) in the app.

## Privacy

Your projects stay on your computer, and prompts go to the agent provider you choose, under that provider's terms.

No telemetry receiver is configured by default, so codeQomposer sends no product usage data. See [Product usage data](./docs/user/telemetry.md).

The app still uses the network for some features. For example:

- it fetches the model list from the public [T3 Code repository](https://github.com/pingdotgg/t3code), unless you turn off provider update checks;
- it fetches model prices from the public [LiteLLM repository](https://github.com/BerriAI/litellm) to estimate usage costs;
- when you use local speech, it downloads the files it needs from T3 Code's [audio.cpp releases](https://github.com/pingdotgg/audio.cpp/releases) and from Hugging Face;
- agent installs, sign-ins, updates and source control connect to the services you use them with.

## Build from source

You need Windows x64, [Vite+](https://viteplus.dev/guide/), and the [Windows installer prerequisites](./docs/operations/00_development.md#windows-installer-prerequisites) (Rust, Python 3 and Visual Studio Build Tools).

```powershell
git clone https://github.com/ExtraHighEffort-Labs/codeQomposer.git
cd codeQomposer
vp i
vp run dist:desktop:codeqomposer
```

`vp i` needs a network connection. It downloads Cursor's official SDK package from npm, checks it against a pinned hash and rebuilds a local patch from it (`scripts/cursor-sdk-patch.cjs`). Git ignores that patch, because the SDK is not open source.

The installer is written to `release/`. [Windows build and release notes](./docs/operations/codeqomposer-windows.md) have the details.

## Documentation

- [Tester guide: a five-minute exercise](./TESTING.md)
- [Install codeQomposer](./docs/user/install.md)
- [Start a conversation](./docs/user/getting-started.md)
- [FAQ](./docs/user/faq.md)
- [All docs](./docs/README.md)
- [Contributing](./CONTRIBUTING.md) and [security](./SECURITY.md)

## Credit and license

codeQomposer is a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc., which did the work this project is built on. The source code is released under the [MIT License](./LICENSE), which keeps T3 Tools' copyright notice. The license covers source code only. The T3 Code name and logos are T3 Tools' trademarks, described in [TRADEMARK.md](./TRADEMARK.md). Third-party notices are in the app under **Settings → About → Licenses**.

Upstream's phone app source, marketing site and docs site are not part of this repository, and neither is the T3 Connect relay.

Some names keep their upstream form for compatibility, such as `@t3tools/*` packages, the `t3` command name in the source and `T3CODE_*` environment variables. Please do not report codeQomposer problems to the T3 Code project.
