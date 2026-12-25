# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Choose **Usage** at the foot of Projects for the current allowance. For details, open **Settings → Providers & models → Usage** or press `mod+u` (web/desktop outside terminals). On mobile, pick **Usage**.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits tab), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Check the account for a chat

On web and desktop, open **Usage** from a chat to see the accounts on its machine that report usage, plus the one this chat uses. Choose **Show N without usage** for the rest, or **Turn on in Settings** to change which agents are on. Selecting an account lets you inspect it without switching.

- **Models**: Choose an account, model and effort for your next message. Your draft stays in the composer.
- **Limits**: **This account** shows the windows its provider reports, with readings collected on this device over the last seven days. Turn on alerts for an account to see a notice when a reading crosses 95%, reaches 80% weekly or resets. **All accounts** pools every account's [subscription limits](#subscription-limits).
- **Context & cost**: Shows the chat's context and available usage figures. File and tool estimates can differ from a provider's token count.
- **Stopped run**: Review compatible accounts before resuming. **This run only** keeps the chat's default model for later messages. codeQomposer never switches accounts on its own.

Choose **Detailed usage report** in the top bar for cost and token history across environments.

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Usage access**: codeQomposer reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; you can decline all of them and keep chatting. Change your answer per agent in **Settings → Providers & models → [provider] → Usage access** (web/desktop); turning it off stops future scans. For ZCode there is no history to read: codeQomposer uses the ZCode Desktop sign-in to ask Z.ai how much of your plan is left. Grok Build, OpenCode Go and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<codeQomposer home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## Read usage from the CLI

> **Not in the Windows beta:** codeQomposer installs [no `t3` command](./install.md#command-line).

Run these commands on the machine hosting your codeQomposer server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
t3 usage limits
t3 usage tokens
t3 usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown in the detailed usage report and choose **Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<codeQomposer home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits → All accounts** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines). Filter it by environment or provider, and refresh every selected machine at once. A link to an account whose only limits come from an [HTTP quota source](#connect-an-http-quota-source) opens here.

- **In chat**: The thread details card shows the current model's limits (web/desktop). The 5-hour and weekly bars are always listed; select the agent's name to see any others. A limit that needs attention stays listed. `/usage-limits` in the composer opens them without running the agent; if the card has none to show, it opens **Usage → Limits** for that account. On mobile it shows the current model's snapshot. Hide the row in **Settings → Appearance → Conversation details → Usage limits**. Drag the grip at an item's left edge to reorder the thread details card. When the card shows two columns, usage, context and machine load keep to the second one.
- **Reset credits**: Under **All accounts**, click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a [Go API key](./providers-opencode.md#opencode-go).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the five-hour and weekly Gemini and Claude/GPT limits. codeQomposer runs `agy usage --json` with a temporary copy of that account's sign-in, which needs Antigravity CLI 1.5.22 or later. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

## Connect a CLIProxyAPI hub

Open **Settings → Providers & models → Usage limits**, choose the environment, and choose **Add hub**. Enter the **Hub URL** and **Management key**. Choose **Remove** beside the hub when you no longer need it. Pools Codex, Claude, and Grok accounts under **Usage → Limits → All accounts** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

## Connect an HTTP quota source

Open **Settings → Providers & models → Usage limits → Add HTTP source** with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
