# Codex

Use your ChatGPT plan or an existing Codex CLI login to run Codex in codeQomposer.

## Set up Codex

Click **Set up** next to Codex on the Welcome page. Choose **Continue with ChatGPT** to [connect a ChatGPT account](#connect-a-chatgpt-account), or your Codex CLI. codeQomposer installs the CLI if it is missing, then starts the CLI's own sign-in.

- **Same computer**: OpenAI's sign-in page opens in your browser. Sign in with your ChatGPT account and codeQomposer updates.
- **Another device**: codeQomposer shows a code. Open the link, enter the code, and sign in. The first time, turn on device code sign-in in your ChatGPT security settings.
- **API key**: Pick **API key** as the sign-in method and paste your key.

In **Settings → Providers & models → Add provider → Codex** (select your target environment first for remote machines), the same choice is **Continue with ChatGPT** or **Add and sign in with Codex CLI**.

## Use an existing Codex login

Run `codex login` on the environment's machine, or `codex login --device-auth` to enter a code in a browser on any device. To sign in from codeQomposer instead, choose **Add provider → Codex → Add and sign in with Codex CLI** in **Settings → Providers & models** and run the prepared command; the new account gets its own profile by default. To use a custom binary or `CODEX_HOME`, fill them in under **Advanced** when you add the provider. See [provider setup](./install.md#providers) for installation details.

If provider status checks time out on a slower machine, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the server environment and restart. See [Provider check timeouts](./install.md#provider-check-timeouts).

## Use multiple accounts

To add another ChatGPT account, choose **Add provider → Codex → Continue with ChatGPT** in **Settings → Providers & models**. You can also configure multiple CLI logins with a **shadow home** so work and personal accounts can continue the same threads:

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | CODEX_HOME path | Shadow home path    |
| -------------- | --------------- | ------------------- |
| Codex Work     | `~/.codex`      | _(leave empty)_     |
| Codex Personal | `~/.codex`      | `~/.codex_personal` |

- Both instances must share the same **CODEX_HOME path**. Keep the shadow directory fresh—don't copy your full Codex home into it.
- The shadow account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **CODEX_HOME path** (no shadow home) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **CODEX_HOME path** from the model picker.

## Connect a ChatGPT account

**Continue with ChatGPT** runs Codex on a ChatGPT account connection, and codeQomposer manages the Codex runtime for it. Connections you made earlier keep working as before.

- **Usage limits**: codeQomposer cannot show 5-hour and weekly limits for this connection. **Manage usage** opens shared usage and credits in ChatGPT. Use a Codex CLI subscription sign-in to see limits in codeQomposer.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- **Speed options**: Fast and Ultrafast speeds are not available on this connection. [Use an existing Codex login](#use-an-existing-codex-login) for them.
- **Use existing CLI** on the connection's settings switches it to the Codex CLI.
- Disconnecting stops running threads while preserving history.

## Features and options

- Choose **Persistent** under **Reasoning** in the model picker to let Codex work longer on a task. This can use up your limits faster. Choose another level to turn it off. Only models and accounts that offer Persistent show it.
- **Image generation**: Supported when your Codex version, model, and account allow it. If disabled in Codex config, add `-c features.image_generation=true` to the instance's **Launch arguments** (applies to new sessions).
- **Async questions**: Codex can ask a question while continuing to work; answer in the question panel (steers the active turn or starts a new one) or dismiss it without sending.
- **App access approvals**: Respond to external app access requests directly in chat (one-time, session, or permanent depending on the tool).
- **MCP OAuth sign-in**: Open **Settings → Tools & MCP**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into **Finish sign-in** (requires provider management permission).
- **Daybreak**: Models with cyber access programs show a **Cyber Access** option (`Standard` or `Daybreak`, initialized from `daybreak = true` in `config.toml`).
- **Usage limits**: Limit stops display the exhausted window, reset time, and (on workspace plans) whether credits or spend limits need adjustment.
- **Feedback to OpenAI**: Send `/feedback <description>` in an existing Codex thread to upload conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—codeQomposer's built-in preview browser uses its own separate session.
