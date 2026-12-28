# codeQomposer for Windows

This page covers how the Windows x64 build behaves, how to build it and how releases are published. To install a released build, follow [Install codeQomposer](../user/install.md), then [start a conversation](../user/getting-started.md).

## Install and profiles

The per-user installer writes `%LOCALAPPDATA%\Programs\codeQomposer\codeQomposer.exe` and `Uninstall codeQomposer.exe`. Its app ID is `com.codeqomposer.app`. The installer registers `codeqomposer://` for app callbacks and links, leaving `t3code://` to T3 Code. A normal uninstall keeps the data folders. If the older beta already occupies the install folder, use the alternate folder offered by Setup. The apps have separate uninstallers.

Quit the previous beta before opening the new app. Windows migrates the default backend home and Electron profile as a pair, into `%USERPROFILE%\.codeqomposer` and `%APPDATA%\codeqomposer`. The saved connection catalog needs the encryption key from the matching `Local State` on the same Windows account. An initialized pair stays in place. If only one side exists, the old key is missing or the destination contains unrecognized storage, startup stops before it can mix profiles. Keep both sets of folders intact and restore matching backups together.

Migration skips development builds and launches with explicit home or user-data settings. Command-line paths take precedence over the equivalent environment variables. Redirecting just one root keeps the other inside that test location. Use both paths for a custom installation with separate roots.

Setup leaves project checkouts, scratch projects and Git worktrees in their original locations because the database and Git refer to them by absolute path. Keep those folders. The app copies persistent settings, saved connections, conversations and notes, and skips transient process records, caches and generated launchers. It checks for locks before copying and again before committing a copy. Close the earlier beta and stop its server before retrying a blocked move. The migration journal ties both staged copies together. Chromium restores IndexedDB records from the copied profile under the new app origin before the first window opens. A retry fills only missing records, including file attachments. After an interruption, relaunch to retry. Keep any staging folders until both conversations and connections have been checked. Never merge individual Chromium databases or transplant a lone `Local State` file.

**When the local server cannot start.** The startup recovery window names the failure, links to the releases page, counts the switched-on saved connections and says how many links wait. To count them it loads the saved-connection catalog as a normal start does: Electron's safeStorage decrypts the whole catalog, credentials included, with your Windows account's data protection (DPAPI), and if no catalog file exists yet, the older saved-environment list and its secrets are moved into a new encrypted catalog. Only the count is shown, and nothing leaves the computer. **Open saved connections** opens the main window without this computer's server: that window runs as with the local environment turned off, saved connections sign in with their own stored credentials, and waiting links open in it. The backend keeps retrying; once it starts, the window keeps working on saved connections, offers **Reload** and never reloads on its own. Local mode still binds only to loopback.

**Hosted services stay off.** A codeQomposer build carries no hosted sign-in, relay or hosted app configuration, even when the build machine's environment or `.env` files define them. A profile that an upstream build linked to T3 Connect keeps its saved link and credentials, but this build starts, registers and recovers no tunnel for it, publishes no agent activity, offers no hosted approval links and gives webhook tasks only local addresses. **Settings → Sharing and access** describes the saved link from what the selected server reports (paused when the server's build has no hosted services, linked when a server with them keeps using it), with a confirmed **Unlink** that needs the Manage relay permission and contacts nothing hosted. Local pairing, projects, agents and their integrations are unaffected.

**Network consent.** Local mode scans and listens only on the effective loopback interface. Choosing remote access allows the selected LAN interface to listen. Windows may then ask for inbound consent for this executable. Windows names the app by its executable, so the prompt shows **codeQomposer** at `%LOCALAPPDATA%\Programs\codeQomposer\codeQomposer.exe`, as do Task Manager and the setup window. Check that name and path and choose the networks you intend to share with. If Windows retained a denial, review the installed app's specific inbound permission only when you want to share it. Running copies from different extraction folders gives Windows different application paths. Provider sign-in and outbound calls follow their existing settings. The installer creates no firewall exceptions.

A build updates itself only if it is a release installer built while `trustedUpdateKeys` held a public key. See [Automatic updates](#automatic-updates). Earlier betas and portable ZIPs have no update feed, so they upgrade with a downloaded installer. The app keeps its own private CLI launcher.

## First run setup and recovery

The interactive x64 installer extracts a temporary copy to run the bundled setup screen offline.
Allow space on the temporary drive for the unpacked app. The installed app opens Welcome on the
next launch. Silent packaging checks keep the unattended path.

For **Settings → About → Review update**, distribute the original installer and checksum list
together. Optionally include `RELEASE_NOTES.json` with the same package version and a `notes`
array of objects containing `title` and `detail`. The review can show up to eight entries.
Use a trusted source. A matching companion checksum cannot authenticate the publisher.

Setup retains verified installers in `%LOCALAPPDATA%\codeQomposer\Installers`. The in-app
rollback requires a retained installer and a record linking its digest to the same migration
manifest as the current build. Treat a changed manifest as a reason to stay on the current build.
The app rejects installers from before 0.1.0, even when the database fingerprint matches.

## Rebuild

Use the repository's pinned Node and Vite+ tooling on Windows x64, with the [Windows installer prerequisites](./00_development.md#windows-installer-prerequisites). Run `vp run dist:desktop:codeqomposer` from the repository root. For a portable ZIP, use `vp run dist:desktop:codeqomposer:zip`. Output goes to `release/`. The installer target uses the desktop artifact builder, Electron, the Windows server sidecar and its native payload checks. It omits the optional prewarmed compile cache and bundled Linux/WSL runtime.

On hosts with an existing MSVC Rust toolchain, the packager also supports a prebuilt resource monitor. Use it when the packager's prerequisite check reports Visual Studio components that the monitor build itself does not need. [Faster local installer](#faster-local-installer) builds do not need this manual step. For a separate Cargo output directory:

```powershell
$env:CARGO_TARGET_DIR = Join-Path $env:LOCALAPPDATA 'codeQomposer-build/cargo'
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-pc-windows-msvc
if ($LASTEXITCODE) { throw "Resource monitor build failed" }
$env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = 'true'
node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64 --build-version 0.1.0 --output-dir release
```

### Faster local installer

For local packaging checks, use fast compression to trade a larger file for a shorter build. Never publish the unsigned local installer.

```powershell
vp run dist:desktop:codeqomposer --local-fast-compression
```

It writes `codeQomposer-Local-Setup-0.1.0-x64.exe` to `release-local/`. If only the Visual Studio prerequisite fails, the local builder warns and prepares the resource monitor first. Packaging can then proceed with a verified cached binary or a successful locked Cargo build. All other missing prerequisites still block packaging. The installer is marked as a local build and carries no update feed. `update-signing.ts` refuses it, even under a release name.

Local builds keep verified copies of the web bundle and the resource monitor in `node_modules/.cache/local-desktop-build`. They reuse a copy only when sources, settings, commit, dependencies and toolchain match, so every new commit rebuilds the web bundle. Damaged or mismatched copies are rebuilt automatically. Delete that folder to force a full rebuild, and also after hand-editing files inside `node_modules`, because edits to build tools there are not noticed. Release builds never use it.

The flag has no environment variable. The build stops if you combine it with signing, mock updates, another platform or target, or `T3CODE_DESKTOP_UNTRUSTED_BUNDLE`. It also refuses to run in CI or to write to `release/` or `release-mock/`.

The interactive setup screen requires a release filename and matching `SHA256SUMS.txt`. Test a local installer only in a disposable Windows account or VM. Silent setup (`/S`) replaces the current user's installed app.

## Release names and versions

Use the same three-part version in the app and its artifacts. For example, release `0.1.0` uses tag `v0.1.0` and installer `codeQomposer-Setup-0.1.0-x64.exe`. The next patch is `0.1.1`. A later minor release can be `0.2.0`. There is no padding or letter suffix.

Pass `--build-version 0.1.0` to the artifact builder. It sets `CODEQOMPOSER_BUILD=1` for compilation. The web, desktop and server bundles each record that version. A missing or mismatched marker means you must rebuild before packaging. Leave the source package versions at the upstream base (`0.1.17`). Provider compatibility checks use that base only for branded builds.

## Distribution

Each build is published on [GitHub Releases](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases), and earlier ones stay published. Each tag points to the public source snapshot on `prod`. The app shows the build commit from the development repository, which has a separate history. The release includes these files.

| Asset                                 | Purpose                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `codeQomposer-Setup-0.1.0-x64.exe`    | The installer                                                                                                                     |
| `SHA256SUMS.txt`                      | SHA-256 of that release                                                                                                           |
| `codeQomposer-0.1.0-LGPL-sources.zip` | Source of the LGPL libraries in the installer (heic-to with libheif and libde265, lamejs). Refresh it when those versions change. |

**Settings → About → Releases** and the startup recovery screen open that page. Download with the browser or with `gh release download v0.1.0 -R ExtraHighEffort-Labs/codeQomposer`, then compare the installer digest before running it:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\codeQomposer-Setup-0.1.0-x64.exe
Get-Content .\SHA256SUMS.txt
```

Setup is unsigned. Windows cannot verify the publisher by an Authenticode certificate. A downloaded installer may trigger an unknown-publisher or SmartScreen reputation warning, and organizational policy can block it. A matching hash verifies the bytes against the checksum in the release. Follow your organization's software policy. This warning is separate from firewall consent. See [Microsoft SmartScreen documentation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation).

The source build command above embeds the commit in both the desktop package metadata and the support view. It produces an installer from a clean checkout with the pinned dependencies; independently packaged files need not have identical timestamps or hashes.

## Automatic updates

Installed builds read one file, `latest.yml`, from a permanent release tagged `update-feed`. It names one version, the installer's address on that version's own release, its size and its SHA-512. Publishing a release and offering it are therefore separate steps, and the feed works while every release is a prerelease.

The app accepts an update only if `latest.yml` carries a valid Ed25519 signature from a key in `trustedUpdateKeys` (`packages/shared/src/updateManifest.ts`). GitHub access alone cannot push an update. The signature covers everything except the release notes, so never treat notes from the feed as proven. It does not expire: a PC on an old build would still accept an older signed release that is newer than its own.

While `trustedUpdateKeys` is empty, builds carry no feed and `sign` refuses to run. The first release with keys must still be installed by hand.

### Test an update

A test build trusts one throwaway key and a server on this computer. It must never use a release key, because the signature does not cover the address. Make a key outside the repository with `ssh-keygen -t ed25519 -f <file>`, press Enter twice for no passphrase, and delete it afterwards.

1. Print its public half with `node scripts/update-signing.ts public-key --mock-key-file <file>`.
2. Build 0.1.0 and 0.1.1 separately with `--mock-updates`, `--mock-update-key <public key>` and `--mock-update-server-port 3000`. They go to `release-mock`. A release build refuses a test key, and `sign` refuses to treat a test build as a release.
3. Beside the newer installer, write `SHA256SUMS.txt` with its lowercase SHA-256, two spaces and the installer filename on one line. Then sign it with `--mock-update-server-port 3000 --mock-key-file <file>`.
4. Install the older one, run `node scripts/mock-update-server.ts`, which serves `release-mock` on port 3000, and update from the app. To serve another folder, set `T3CODE_DESKTOP_MOCK_UPDATE_SERVER_ROOT` to its full path.

Setup replaces the installed codeQomposer of the current Windows user, whichever folder you choose. Use a test computer or account that has no real one.

## Verification

Run `vp run check <paths>` on the files you changed and `vp test run <files>` on the tests beside them.

On Windows, some upstream tests fail with or without codeQomposer changes because they need POSIX symlinks, systemd, launchd or Linux desktop services. Compare failures case by case against the same command run on the previous release source.
