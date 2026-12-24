# codeQomposer for Windows

This page covers how the Windows x64 build behaves, how to build it and how releases are published. To install a released build, follow [Install codeQomposer](../user/install.md), then [start a conversation](../user/myharness-getting-started.md).

## Install and profiles

Setup installs for the current user. By default the optional **codeQomposer** Start menu shortcut points to `%LOCALAPPDATA%\Programs\myharness-preview\myHarness Preview.exe`. The executable, app identifier and profile folders keep the former name myHarness so that installs upgrade in place.

The application uses `com.myharness.preview`, the `myharness-preview://` callback scheme, the Electron profile in `%APPDATA%\myharness-preview` and the backend home in `%USERPROFILE%\.myharness-preview`. Projects stay in their original directories. Setup registers `myharness://` for the current user, so MCP clients outside codeQomposer get thread links they can open before the first launch. An update or rollback reinstalls at once and keeps the registration; a real uninstall removes it while it still points at the installed app. `t3code://` is left to any installed T3 Code.

If you previously launched a portable ZIP with a custom profile, keep its environment, backend home and `--user-data-dir` arguments. Change only the executable in that launcher to the installed one. A different profile can look empty even though the original is intact. Setup registers the sign-in callback at the installed executable. Launching an old portable copy can register its path again; start the installed app to restore its handler.

**When the local server cannot start.** The startup recovery window names the failure, links to the releases page, counts the switched-on saved connections and says how many links wait. To count them it loads the saved-connection catalog as a normal start does: Electron's safeStorage decrypts the whole catalog, credentials included, with your Windows account's data protection (DPAPI), and if no catalog file exists yet, the older saved-environment list and its secrets are moved into a new encrypted catalog. Only the count is shown, and nothing leaves the computer. **Open saved connections** opens the main window without this computer's server: that window runs as with the local environment turned off, saved connections sign in with their own stored credentials, and waiting links open in it. The backend keeps retrying; once it starts, the window keeps working on saved connections, offers **Reload** and never reloads on its own. Local mode still binds only to loopback.

**Hosted services stay off.** A codeQomposer build carries no hosted sign-in, relay or hosted app configuration, even when the build machine's environment or `.env` files define them. A profile that an upstream build linked to T3 Connect keeps its saved link and credentials, but this build starts, registers and recovers no tunnel for it, publishes no agent activity, offers no hosted approval links and gives webhook tasks only local addresses. **Settings → Sharing and access** describes the saved link from what the selected server reports (paused when the server's build has no hosted services, linked when a server with them keeps using it), with a confirmed **Unlink** that needs the Manage relay permission and contacts nothing hosted. Local pairing, projects, agents and their integrations are unaffected.

**Network consent.** Local mode scans and listens only on the effective loopback interface. Choosing remote access allows the selected LAN interface to listen. Windows may then ask for inbound consent for this executable. Windows names the app by its executable, so the prompt shows **myHarness Preview** at `%LOCALAPPDATA%\Programs\myharness-preview\myHarness Preview.exe`, as do Task Manager and the setup window. Check that name and path and choose the networks you intend to share with. If Windows retained a denial, review the installed app's specific inbound permission only when you want to share it. Running copies from different extraction folders gives Windows different application paths. Provider sign-in and outbound calls follow their existing settings. The installer creates no firewall exceptions.

The application does not update itself. It has no update feed; upgrades use a downloaded installer, and the app keeps its own private CLI launcher.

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
Reinstalling an older executable will not undo migrations.

## Rebuild

Use the repository's pinned Node and Vite+ tooling on Windows x64, with the [Windows installer prerequisites](./00_development.md#windows-installer-prerequisites). Run `vp run dist:desktop:myharness-preview` from the repository root. For a portable ZIP, use `vp run dist:desktop:myharness-preview:zip`. Output goes to `release/`. The installer target uses the desktop artifact builder, Electron, the Windows server sidecar and its native payload checks. It omits the optional prewarmed compile cache and bundled Linux/WSL runtime.

On hosts with an existing MSVC Rust toolchain, the packager also supports a prebuilt resource monitor. Use it when the packager's prerequisite check reports Visual Studio components that the monitor build itself does not need. For a separate Cargo output directory:

```powershell
$env:CARGO_TARGET_DIR = Join-Path $env:LOCALAPPDATA 'myHarness-build/cargo'
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-pc-windows-msvc
if ($LASTEXITCODE) { throw "Resource monitor build failed" }
$env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = 'true'
node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64 --build-version 0.0.34-myharness-b --output-dir release
```

## Release names and versions

Releases are named `0.0.NNNx`: a three-digit number and one letter. The first public beta is 0.0.034b. The name is for people. Package files, installers, tags and version checks need semver, so every name maps to one build version:

| Release name | Build version        | Tag                   | Installer                                       |
| ------------ | -------------------- | --------------------- | ----------------------------------------------- |
| `0.0.034b`   | `0.0.34-myharness-b` | `v0.0.34-myharness-b` | `codeQomposer-Setup-0.0.34-myharness-b-x64.exe` |
| `0.0.034c`   | `0.0.34-myharness-c` | `v0.0.34-myharness-c` | `codeQomposer-Setup-0.0.34-myharness-c-x64.exe` |
| `0.0.035a`   | `0.0.35-myharness-a` | `v0.0.35-myharness-a` | `codeQomposer-Setup-0.0.35-myharness-a-x64.exe` |

- **Forward.** Drop the leading zeros from the number and append `-myharness-` and the letter. The reverse pads the number to three digits.
- **Letters.** Use a to z. After z, raise the number and start again at a: 0.0.035a follows 0.0.034z. Semver compares letters as text, so `aa` would sort before `b`.
- **Identity.** `isMyHarnessVersion` in `packages/shared/src/releaseResource.ts` recognises `-myharness-<letter>`. A version it misses builds upstream T3 Code's identity, so pass the build version exactly.
- **Build.** Pass the build version with `--build-version` and leave the `package.json` versions at the upstream base; provider compatibility compares upstream ranges against that base (`myHarnessUpstreamBaseVersion`).
- **Tag and title.** The tag is always `v` plus the build version; release notes links and triage look it up. The release title carries the name, such as **codeQomposer 0.0.034b · Windows x64 public beta**.
- **Order.** The app and its server compare releases through `myHarnessOrderingVersion` in `packages/shared/src/semver.ts`, not by plain semver. Setup replaces the installed build in place, because it matches the app by identity, not by version. Windows shows the file version without the letter.

## Distribution

Each build is published on [GitHub Releases](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases), and earlier ones stay published. Its tag points at the build commit on `prod`. Advance `prod` to that commit before publishing: triage reads its playbook from `prod`, and in-app help links open files there. Each release carries:

| Asset                                              | Purpose                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `codeQomposer-Setup-0.0.34-myharness-b-x64.exe`    | The installer                                                                                                                     |
| `SHA256SUMS.txt`                                   | SHA-256 of that release                                                                                                           |
| `codeQomposer-0.0.34-myharness-b-LGPL-sources.zip` | Source of the LGPL libraries in the installer (heic-to with libheif and libde265, lamejs). Refresh it when those versions change. |

**Settings → About → Releases** and the startup recovery screen open that page. Download with the browser or with `gh release download v0.0.34-myharness-b -R ExtraHighEffort-Labs/codeQomposer`, then compare the installer digest before running it:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\codeQomposer-Setup-0.0.34-myharness-b-x64.exe
Get-Content .\SHA256SUMS.txt
```

Setup is unsigned. Windows cannot verify the publisher by an Authenticode certificate. A downloaded installer may trigger an unknown-publisher or SmartScreen reputation warning, and organizational policy can block it. A matching hash verifies the bytes against the checksum in the release. Follow your organization's software policy. This warning is separate from firewall consent. See [Microsoft SmartScreen documentation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation).

The source build command above embeds the commit in both the desktop package metadata and the support view. It produces an installer from a clean checkout with the pinned dependencies; independently packaged files need not have identical timestamps or hashes.

## Verification

Run `vp run check <paths>` on the files you changed and `vp test run <files>` on the tests beside them.

On Windows, some upstream tests fail with or without codeQomposer changes because they need POSIX symlinks, systemd, launchd or Linux desktop services. Compare failures case by case against the same command run on the previous release source.
