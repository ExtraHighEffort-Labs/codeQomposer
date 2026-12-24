# Product usage data and diagnostics

codeQomposer sends no product usage data. It has no built-in receiver, telemetry is **Off** by default, and it includes no phone app. Prompts, responses and file contents are never part of usage events.

## Send usage events to your own receiver

Usage events leave a computer only when all three of these are set on it:

1. `T3CODE_TELEMETRY_HOST`, the address of a receiver you run, in the server's environment.
2. `T3CODE_TELEMETRY_KEY`, that receiver's key, in the same environment.
3. Your opt-in. Restart codeQomposer, then choose **Minimal** or **Full** in **Settings → Advanced → Privacy and data → Telemetry**, or set `T3CODE_TELEMETRY_ENABLED=true`.

Without a receiver and a key the level stays Off, whatever you chose earlier, and Settings does not show **Telemetry**.

## Levels

- **Minimal** sends [individual usage events](#what-minimal-sends) with hashed IDs.
- **Full** adds [custom model names and more diagnostics](#what-full-adds), such as crash and performance reports. A custom model name [can reveal a private deployment](#what-full-can-reveal). Full takes effect as soon as you select it.
- [**Off**](#turning-telemetry-off), the default, stops usage events, automatic error reports and connection diagnostics. codeQomposer sends no event when you turn telemetry off.

### What Minimal sends

- **App and host:** app version, release channel, operating system, CPU architecture, WSL distribution family (such as Ubuntu or "other"), server mode, and client type.
- **Clients:** surface (web, desktop or CLI), browser name, device type and model, how the client connects, and the number of threads and projects.
- **Turns:** provider, catalog model name, reasoning effort, service tier, permission and interaction mode, how the turn started (for example scheduled or by a subagent), outcome, duration, and token counts.
- **Tools and features:** names of codeQomposer tools that agents call, their outcome and error code, delegated task results, some feature names, and the outcome of ChatGPT sign-in and account transfer.
- **Links:** hashed IDs that link an install to its devices and T3 Connect account.

Each event has its own ID and timestamp. No level sends repository names. Minimal sends a model name when codeQomposer's bundled catalog has it, or when the provider's own list has it and you sign in to the vendor directly. Any other model appears as `custom:<driver>`, for example `custom:codex`. This covers a custom endpoint or gateway, a cloud deployment such as Bedrock, and a sign-in that codeQomposer cannot identify.

### What Full adds

- Custom model names, after filtering.
- Provider sign-in type (such as a Claude plan, an API key or a custom endpoint), the number of provider instances, and the provider drivers you enabled.
- Names of settings you changed from their default, never their values. This includes the Labs features you turned on.
- How many tool calls of each kind a turn made, and how often it used each tool from a fixed list. Every other tool is counted as "other". Commands, file paths, and the names of MCP servers and custom tools are never sent.
- The version of the provider CLI, time to first output, how long the database took to open, stall signals with memory use, and a summary of slow operations at most once every 6 hours.
- Counts of provider processes that stopped by themselves, desktop window crashes and unclean server stops.
- Automatic error reports: the error class or failure code, up to 8 codeQomposer source file names with line numbers, a fingerprint, and a repeat count. They never include the error message or the full stack.

### What Full can reveal

A custom model name can reveal a private deployment, an internal proxy, or a company name. codeQomposer filters out URLs, spaces, unusual characters and common token and email patterns. When it recognizes a local model path, it keeps only the file name. Filtering cannot catch every sensitive value, so treat the name as sent.

## How your choice applies

Your choice is saved on this device. codeQomposer also writes it to each connected computer that has a receiver, that you can change and that is not locked. Settings lists a computer when its level differs from this device.

- **Lowering** applies at once to those computers. Later, a device with the lower choice also lowers a computer when it connects, unless the computer has a newer choice.
- **Raising** never turns on a computer that is Off without asking first. Only the computers you select change.
- **Not changed:** read-only connections, offline computers, and those locked by an [environment variable or managed policy](#environment-variables-and-managed-policies).
- **Unreadable settings:** if a saved choice exists but cannot be read when codeQomposer starts, it uses Off until it can.

## Turning telemetry off

Each device or computer that applies Off stops sending telemetry, drops queued events and cancels retries. Turning telemetry back on does not send the discarded events. Requests already in progress can finish.

Off does not stop your own [OpenTelemetry export](#export-diagnostics-to-your-own-opentelemetry-receiver), local logs, or traffic that features need, such as provider requests.

## Environment variables and managed policies

These take precedence over the saved setting and lock it. Settings then shows the locked level and what locks it.

- **Server:** set `T3CODE_TELEMETRY_TIER=off|minimal|full`, `T3CODE_TELEMETRY_ENABLED=false`, or `DO_NOT_TRACK=1` before starting. Precedence: managed policy, then `DO_NOT_TRACK`, then `T3CODE_TELEMETRY_ENABLED=false`, then `T3CODE_TELEMETRY_TIER`, then `T3CODE_TELEMETRY_ENABLED=true`, then CI detection, then the saved setting. An unknown `T3CODE_TELEMETRY_TIER` value means Off. `T3CODE_TELEMETRY_ENABLED=true` turns a saved Off into Minimal.
- **Desktop app:** set the variables as Windows user environment variables, or in your PowerShell profile or login shell profile, then restart the app. The app sends no telemetry until your own shell has answered, because it could hold an opt-out.
- **Managed policy:** administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.

## Connection diagnostics

T3 Connect connection traces are a separate channel. They contain step timings, request paths, environment and thread IDs, error types and the app version, never addresses, logs or error messages. codeQomposer builds have no destination for them. Off, the server environment variables above, or `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED` also stop them.

## Agent feedback

Upstream can let agents report problems to its authors. codeQomposer has no receiver for those reports, so the feature is off and Settings does not show it.

## Agent activity for mobile notifications

**Settings → Connections → Sharing and access → Publish agent activity** sends project and thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is not telemetry, and the telemetry level does not change it. Turn it off on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from telemetry, and Off does not stop it.

Open **Settings → Advanced → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
