# Development

## First checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

Clone the repository:

```sh
git clone https://github.com/ExtraHighEffort-Labs/codeQomposer.git
```

From the repository root:

```sh
vp i
vp run dev --no-seed
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser). Prefer a container? See Dev container.

A plain clone like this one keeps state in `~/.t3/dev` (or `T3CODE_HOME` when set) and gets no automatic seed. To keep a second clone separate, use `vp run dev --home-dir <clone>/.t3 --no-seed`. An ordinary linked worktree also starts with `vp run dev --no-seed`; see [Running dev servers](#running-dev-servers).

## Running dev servers

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. In an ordinary linked worktree add `--no-seed` to `dev`, `dev:server` and `dev:desktop`.
- To hot reload a trusted worktree in the desktop app you already have open, run `vp run dev:web` in that worktree and paste its **Local** URL into **View → Use Custom Frontend…**. This starts only Vite. The checkout needs the desktop frontend plugin in its Vite config and a compatible desktop bridge and server API. Leave T3 Connect settings unset to inherit the desktop build’s public configuration. See [custom frontends](../user/custom-frontends.md) for LAN and Tailscale setup, verification and recovery.
- Pass flags directly after the task name (e.g. `vp run dev --home-dir <clone>/.t3 --no-seed`, `--browser`).
- **Restarts:** Edits under `apps/server/src` or `packages/*/src` restart the server. While agents run, the restart waits for them, and the server closes its sessions before it stops. Terminals do not hold a restart; to restart sooner, stop the command and run it again.
- **Working inside a dev instance:** `vp run dev --no-seed --no-watch` keeps the server running while agents edit its checkout; web edits still hot reload. Code the server loads on demand or runs in a helper process still comes from the edited files, so prefer a separate worktree for a long-lived instance.
- **State and ports:** Linked worktrees default to `<worktree>/.t3/userdata` (outranking `T3CODE_HOME`). Plain clones and the main checkout default to `~/.t3/dev`. Never point a dev server at `~/.t3/userdata`. Read actual ports from `[dev-runner]` output (`T3CODE_PORT_OFFSET` / `T3CODE_DEV_INSTANCE` override).
- **Seeding and real profiles:** Without `--no-seed` or `T3CODE_DEV_SEED=0`, the first start of a linked worktree with no database copies a read-only snapshot of `~/.t3/userdata/statev2.sqlite` when it is at most 500 MiB. That reads a real profile. Use `--no-seed` and synthetic data instead; see [Test data](../../AGENTS.md#test-data).
- **Refreshing the dev database:** Stop the dev server, then run `vp run migrate-dev-db --source <synthetic-statev2.sqlite>`. Without `--source` it reads the live profile. `--base-dir` changes only the destination. The dev runner's large-database warnings name the command without `--source`, so add it.
- **Resource monitor:** First start builds `native/resource-monitor` via Cargo when missing; without Rust, dev starts without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Use the same isolation flags as any dev server (in an ordinary worktree, `vp run dev --share --no-seed`). Add `--built` to serve `apps/web/dist` via `vp build --watch` (no HMR, faster over slow links). Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev—Vite proxies `/api` and `/ws` single-origin.
- **Startup profiling:** `vp run profile:startup --no-seed` captures the first 20 s of Node processes under `.t3/startup-profiles/<timestamp>`.

### Measure history reads locally

Set `T3CODE_DEBUG_HISTORY_READS=1` in the **server process** environment and restart that server. For a managed service, put the line in `service.env` under its T3 home. Only the exact value `1` enables the probe. Unset it and restart to stop. Existing files remain on disk.

Each minute and on clean shutdown, the server appends one aggregate to `debug/history-reads.ndjson` next to the database, with up to three numbered backups at 4 MiB per file. The probe has no upload path. It keeps source thread IDs in memory for a batched read-only lookup. It writes no IDs, titles, search terms, commands, tool names or content.

- `requests` counts calls by route. `open` counts accepted client open signals and skips receipt replays and plain read marks. Windows, snapshots, history and work pages can load automatically.
- `groups` counts rows by route, item kind, source thread (root, fork or subagent), item age and thread inactivity. Both ages use last update time. Inherited rows count against their source. Tasks delegated from a linked environment count as subagents. If the thread changed after the first read in a group, inactivity is unknown.
- `outputs` counts command and tool rows with output present on detail requests, completed command subscriptions and exports. Completed command subscriptions include guest reads and count the text returned. Results can be clipped. Keep exports separate. Agent rows count after response limits, task result lookups count internal reads, and handoffs count selected rows before delivery.
- Check `droppedRows`, `lostIntervals`, missing time ranges and unknown groups before using a low count. The probe limits each batch to 4,096 distinct counter keys. It cannot see local cache hits, prove a person read an output, or establish that deletion is safe.

### Replay provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model. Add scenarios under `SCENARIOS` pointing at a generic ACP fixture (`registry_transcript.ndjson`) or a file in `apps/server/scripts/dev-replay`.

The two **Page demo** models really write `index.html` in the thread's folder, and change it on the second prompt. Use them to try model comparison, Preview versions, and applying a result for free.

Subagents and background shells only exist on ACP v2. To see them, add another local ACP agent in **Settings → Providers & models** with command `node` and arguments `apps/server/scripts/dev-replay-agent.ts --acp-v2` (absolute path), then pick its `Subagents` or `Background shell` model.

### Pairing and sharing

Links and tokens are secrets. See [Pairing and sharing](../../AGENTS.md#pairing-and-sharing) before passing one on.

- The startup output prints a `pairingUrl:` with a one-time token.
- For an expired or spent token, run `node apps/server/src/bin.ts pair` against the intended isolated server. In a linked worktree it targets that worktree's `.t3`. Elsewhere, start the server with `--home-dir <dir>` and pass the same path as `--base-dir <dir>`. Without it, `pair` looks under `T3CODE_HOME` or `~/.t3`, where a running live install is found first.
- `pair` gives standard scopes by default. Connections settings need the admin scopes of the startup link.
- A browser with a reusable dev cookie can use the bare origin.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate one secret once and put it in the main checkout's gitignored `.env` (which `t3.json` links into worktrees):

```sh
openssl rand -hex 32
# Add to .env: T3CODE_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` with the same isolation flags and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore it; see [environment auth](../internals/04_environment-auth.md#reusable-dev-credential).

## Branches and releases

`prod` is the default branch. Branch from it and open pull requests against it. This repository tracks public source snapshots. See [Windows builds and releases](./codeqomposer-windows.md).

## Pull requests

The [root rules](../../AGENTS.md#pull-requests) cover permission and scope.

- Use a plain conventional title (`fix(web): new threads no longer spike CPU`).
- Open with the problem in one or two sentences, explain the fix, list your proof (`Tests kept: none` is fine when nothing clears the [keep bar](../internals/15_testing.md#what-to-test)), and end with model and harness.
- Upload UI before/after images, and short video for motion or timing, to GitHub. Never commit PR-only assets, including `.github/pr-assets/`.
- When asked to babysit, call `watch_pull_request` and end the turn. No polling or sleeps. On checks, comments or conflicts, verify bot findings against source. Fix confirmed findings and explain dismissals in writing. Stay quiet without news. Stop when bots are green on the latest commit.

## Checks

- `vp run test:cached --group-size 2 <file1> <file2>` replays slow test files whose inputs are unchanged; `--verify-hits 1` re-executes one hit. On Windows, Git suites use explicit source and tool inputs, so run `vp test run <files>` after changing anything outside them, such as your local Git configuration.
- Focused iteration: `vp test run <files>`, `vp run check <paths>`, `vp run knip:check`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests (no jsdom) and Node for `*.test.ts`.
- `vp run check` is the one static check: format, lint, type errors and the Effect rules in Oxlint's type-aware pass. Pass paths to check part of the workspace. It runs `effect-tsgo vp check`, the Effect build of Oxlint; stock `vp lint` and `vp check` reject the config's `effecttsgo` plugin. On Windows, open the workspace through WSL for VS Code's `.vscode/tsdk/tsgo`.

## Desktop artifacts

codeQomposer publishes an unsigned Windows x64 installer. This builds it into `release/`:

```sh
vp run dist:desktop:codeqomposer
```

The artifact builder sets the codeQomposer brand at compile time. Use a clean release version such as `0.1.0`. Leave the source package versions at the upstream base. The macOS and Linux targets come from T3 Code and are untested here. Run `vp run dist:desktop:artifact --help` for `--build-version`, `--platform`, `--arch` and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```

WSL support also requires passing the Linux CLI archive via `--wsl-runtime`; see release runbook. For signing and macOS passkeys, see release and Connect setup.
