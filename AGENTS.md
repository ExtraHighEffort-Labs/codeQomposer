# codeQomposer

An unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) (MIT) that wraps provider CLIs behind a Node WebSocket server. It is not affiliated with, endorsed by, or maintained by T3 Tools Inc. Keep T3 package names, paths, commands and protocol ids. Preserve the upstream values of open code, forkability and bring-your-own-subscription access. T3's MIT license covers source code only, so publish under codeQomposer's own branding and say clearly that it is an unofficial fork ([trademark policy](TRADEMARK.md)).

## Before acting

- **Scope.** These are defaults. If a rule conflicts with the task, say so and ask before deviating. Keep approvals, bring-your-own-subscription policy, architecture, security and release safeguards intact.
- **Branches.** Branch from `prod` and target it, unless told otherwise. Publishing, tagging and releases need a maintainer's approval.
- **Before editing model-facing text** (instructions, MCP descriptions or schemas, generated titles), remember that a small copy change can move model behavior. Say what you changed and how you checked it.
- **Before security audits or vulnerability triage**, read [SECURITY.md](SECURITY.md) for trust and intent. Keep security proportional, especially for development and maintainer-only features.

## Protect the running instance

Someone may be controlling this very app remotely.

1. **Processes.** Stop only processes you started. Track PIDs at spawn. On Linux verify a port owner with `ss -H -ltnp` and `/proc/<pid>/cwd` against your checkout. Never kill by name, path or checkout match (`pkill -f`, `pgrep | kill`, guessed PIDs).
2. **Data.** Never run against, open for writing or clean the data of an installed app (`~/.t3/userdata`, `~/.myharness-preview`). Before even a read or copy, apply [Test data](#test-data). In linked worktrees use `vp run dev --no-seed`.
3. **Networking.** Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset in dev. They hardcode localhost and break remote browsers. Vite proxies `/api`, `/ws`, `/oauth` and `/.well-known` on one origin.

## Hit every surface

- **Provider integrations.** Follow [upstream T3 Code](https://github.com/pingdotgg/t3code) for every provider. Before changing a provider, compare the relevant code and tests with upstream. Reuse its authentication, credential handling, SDK/CLI protocols, model discovery, usage permissions, limits and recovery. Preserve codeQomposer's UI and verify behavior with isolated tests. Flag any divergence or conflict with vendor rules or account safety.

Before reporting frontend work done, state which checks apply and what you verified.

- Check chat, Settings, command palette and keyboard shortcuts. Provide a way to see and reverse each change (unsnooze, reopen).
- Consider the local web app and the Electron desktop app (web, shell, IPC and bundled host), including a second computer connecting to a desktop host.
- Check local/LAN, Tailscale, multiple devices and environments. Decide support per adapter for provider features, including Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx and ACP Registry.
- Check agent MCP access and scheduled tasks through the same service as user actions. Give a new field on a user command to the matching MCP tool's input too. Type wire changes in `packages/contracts` and update server and all clients.
- Put logic that renders nothing in `packages/client-runtime`. Before fixing such logic in one app, search the other apps and `client-runtime` for a copy, then fix every copy or share one.
- Ship English only. Update the English source catalog and preserve other catalogs.
- Check for stale guidance. Follow [Documentation](#documentation) before adding text.

## Dev servers

1. Reuse this task's healthy isolated server. For a second checkout, use `git worktree add` outside the current one and remove your temporary worktree at teardown.
2. Check `.t3/setup-running`. Wait while its PID lives, without racing setup. Check `.t3/setup-done` or read the error tail in `.t3/setup-failed`. If there are no markers, run `vp i` yourself. Check setup first for missing modules.
3. Apply [Test data](#test-data) before launch. From the root, `vp run dev` starts server and web. A linked worktree's ignored `.t3` overrides ambient `T3CODE_HOME`. Explicit `--home-dir` wins. A plain clone otherwise shares `~/.t3/dev` and gets no automatic seed. Isolate it with `vp run dev --home-dir <clone>/.t3 --no-seed`.
4. Read actual ports from `[dev-runner]`. They derive from the worktree path but shift if occupied. Retain terminal sessions for servers and builds, and do not detach them (`nohup`, `setsid`, `tmux`) unless asked to outlive the session. On Linux the runner stops above `--memory-limit-gb` (default half RAM, capped at 16 GiB).
5. Keep environments available during inspection and iteration. At teardown stop the whole process tree. `vp` alone does not forward SIGTERM to Vite and the server.

### Pairing and sharing

- Pairing links and tokens are secrets. Give an unpaired user the full unused startup link privately. Never open their link, publish or commit links or tokens, or configure `tailscale serve` manually. For your own browser test, use its own startup URL or a separate pairing credential.
- To share over Tailscale when asked, run `vp run dev --share` with the same isolation flags and wait for `pairingUrl:`. For an expired or spent token, scopes or a reusable dev credential, see [Pairing and sharing](docs/operations/00_development.md#pairing-and-sharing).

## Test data

Use meaningful projects and threads. Copy data one way into isolation, never symlink or write back.

- **Real profiles.** Do not read or copy someone's installed data without their explicit permission. Disable automatic seeding (`--no-seed` or `T3CODE_DEV_SEED=0`) and use synthetic fixtures. If real data is required and unavailable, report the gap.
- **Automatic seeding.** With neither SQLite file present, first worktree startup normally copies a read-only snapshot of `~/.t3/userdata/statev2.sqlite` up to 500 MiB. `--no-seed` prevents this.
- **Permitted refresh.** Stop the dev server first, then use `vp run migrate-dev-db --source <synthetic-statev2.sqlite>`. Omitting `--source` reads the live profile even with `--base-dir`. Migration rebuilds `<worktree>/.t3/userdata/statev2.sqlite`. For an isolated clone, pass `--base-dir <clone>/.t3` before launching with that home.
- Migration keeps recent projects and stopped threads. It removes scheduled tasks, pending work, auth sessions and external environment links. `state.sqlite` is imported only when `statev2.sqlite` is absent.
- Only for direct SQLite inspection or seeding, read [SQLite fixtures](.agents/skills/test-t3-app/references/sqlite-fixtures.md). Stop the test server before direct writes.

## Verifying

- Iterate with `vp test run <files>`, optionally `-t "<name>"`. Use `vp run check <paths>` for format, lint, type errors and the Effect rules in one pass. Without paths it checks the whole workspace. Plain `vp lint` and `vp check` fail with an unknown `effecttsgo` plugin, because only this script loads the Effect build of Oxlint. Run `node -e` from `apps/server` or the owning package for `effect` resolution.
- Before pushing, run `vp run check <paths>` on what you changed and the tests beside it.
- No repo-wide checks (`vp run check` without paths, `vp run -r test` or equivalents) unless explicitly asked.

### Proof by change

| Change                             | Required evidence                                                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Logic, data, state or protocol bug | First reproduce on the target base with the fewest failing tests for that cause. Then fix.                                                                         |
| Backend behavior                   | Focused tests. For a server-only fix without visible UI, also supply a short runtime transcript.                                                                   |
| Purely visual bug                  | Before/after captures. Skip tests for spacing, color, alignment and layout nitpicks.                                                                               |
| Reproducible web bug               | Use `vp run scenarios:prove` in the real app to show failure on base and success on the fix. See [Scenarios](docs/internals/15_testing.md#scenarios).              |
| User-visible frontend              | The primary agent runs one integrated pass after integration via [test-t3-app](.agents/skills/test-t3-app/SKILL.md). Subagents never launch their own dev servers. |

In that pass, walk the flow as a user would. Check layout, visual hierarchy and ergonomics, and fix anything rough before handing back.

For streaming or layout work, default to the free `Replay (dev)` provider. Use a real provider only if the change or diagnosis depends on its behavior and the account owner approves the access and cost. Replay is no substitute when live provider behavior is under test.

### Test design

Read and follow [Testing](docs/internals/15_testing.md) when writing or reviewing tests. It holds the layering, waiting, browser-test, skip and lint rules. Keep this summary aligned with it when policy changes.

- Proof of a fix is not automatically a permanent test. Commit a new test only when it clears the [keep bar](docs/internals/15_testing.md#what-to-test): it catches a realistic regression that existing checks miss, and either normal users would hit it and we would hotfix it, or it guards a high-consequence area. Otherwise record the repro output, scenario or captures.
- Extend an existing case or table before adding a new `it`.

## How it works

Use these terms consistently. **You** are the editing agent. **We/us/maintainers** build on T3 Code. A **user** directs an **agent** (possibly you) through a **client** (web or desktop). A **provider** is its runtime or harness. An **environment** is one server with its machine, filesystem, credentials and state. A **project** is a local workspace record rooted at a directory there. A **thread** holds durable conversation and work history. A **turn** spans the user-agent cycle through follow-up and checkpointing. **codeQomposer home** or **T3 home** is the base data directory, normally with runtime state in `userdata`.

See the [architecture](docs/internals/01_architecture.md) for how commands, events and side effects flow, and the [glossary](docs/internals/00_glossary.md) for other terms.

## Where code lives

- Before changing an area, read its page in [docs/internals](docs/README.md#internals-in-reading-order).
- `apps/server` owns WebSockets, orchestration, providers and checkpoints. Before adding server code read [Effect services](docs/internals/02_effect-services.md).
- `apps/web` is React/Vite and `apps/desktop` wraps it. Logic shared between clients belongs in `packages/client-runtime`.
- `packages/contracts` holds Effect/Schema contracts and small derived helpers. Keep heavy runtime logic out. `packages/shared` uses subpath exports without barrels.
- Repository and package scripts are TypeScript with Effect and `effect/cli`. See [Scripts](docs/internals/17_scripts.md).

## Taste

- Solve the real constraint with the simplest design that works. Avoid scope creep, inherited complexity and speculative abstractions. Keep orchestration pure, complexity in adapters and UI simple. Watch WebSocket payloads, list rendering, dropped frames, stale labels and misleading progress. No continuously repainting animations. They pin the GPU on high-refresh displays.
- For client mutations use `createEnvironmentRpcCommand`. Register protected methods in `CLIENT_GUARDED_RPC_SCOPES` in contracts. Use the command's `permissionAtom` for UI availability. Check grants at execution against the destination environment. The server decides. Keep raw RPC clients in `rpc/` and extend permission tests.
- Server features belong in services. Each `ws.ts` RPC handler, HTTP route or MCP tool decodes input, calls one service method and maps errors.
- [Web UI](docs/internals/10_web-ui.md) components in `apps/web/src/components/ui` own their look. Use `variant` or `size`, never restyle via `className` (`shadcn/no-restyle`). Add generic variants there, keep feature-specific looks in the feature, and put width, flex, margins and positioning on the parent.
- Reusable Effect functions use `Effect.fn("Service.operation")` with stable spans. Preserve names and options. Pass combinators as builder arguments. Unnamed `Effect.fn` creates no span. Use `Effect.gen` for inline programs and layers. Use `Effect.fnUntraced` only for excessive spans (streams, projections, tight loops) or duplicate boundaries. Explain locally.
- Prefer inference and avoid `any`. Default to no comments. Explain hidden constraints, external quirks or invariants nearby in one line, four maximum. Skip names, signatures, steps, history and fix narratives (`t3code/no-low-value-comments`).
- Derive state during render and act in handlers. Reserve React effects for external synchronization. Keep real lifecycle work visible, never hidden in refs or stores. Explain each retained effect with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.

## Pull requests

- Create a PR only on explicit request.
- One problem per PR ([contributing](CONTRIBUTING.md#one-problem)).
- Before writing a PR title or description, or following up on a PR, read [Pull requests](docs/operations/00_development.md#pull-requests).

## Documentation

- Change docs when a decision, constraint or task changes. Replace or remove stale text. Link source instead of copying it. Skip facts obvious from code, catalogs, field lists, control-flow tours and PR summaries. The glossary is vocabulary only.
- `docs/internals/` needs a durable reason, such as an architectural decision and rationale, cross-component constraint or non-obvious trap a maintainer might miss. Keep a purely local reason in a nearby comment.
- `docs/user/` covers user tasks, including operating an installed server. Give major features a concise section in product voice explaining purpose, how to start and surprising choices. Include settings paths where useful. Skip implementation details, contributor tools, visible UI descriptions, per-control pages and cosmetic updates.
- `docs/operations/` covers maintainer setup, release and debugging.

## Plans and work artifacts

Keep plans, research and scratch outside the worktree and out of commits. Track planned work in its GitHub issue.
