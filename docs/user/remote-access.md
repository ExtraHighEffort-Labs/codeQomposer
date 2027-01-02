# Remote access

> **Not in the Windows beta:** T3 Connect, hosted sign-in, the hosted web app, native phone apps, SSH and WSL remote runtimes and the `t3` command. Pairing another device on your own network or over Tailscale works. Sections that use the missing parts describe what the source code supports.

Drive codeQomposer from a browser or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## Machines

Open **Settings → Connections** to see every machine that runs your projects.

- **Connect a machine**: Paste its pairing link or enter the host address and code, or choose **Scan or review a pairing code**. **Review invitation** checks the destination and available permissions; only **Pair devices** uses the code.
- **Machine map**: Select a host to see its projects. Opening a project keeps the files, terminal, preview and conversation on that host. Check the machine name beside **Send** before sending a follow-up.
- **If the connection drops**: Keep typing in the saved view; your draft stays on this device. **Retry now** reconnects without repeating your last command, and **Connection routes** checks other ways to reach the same host.
- **Paired clients and access**: Select a client and review the effect before revoking it. That client must pair again. Deleting an unused invitation stops anyone joining with that link; existing sessions stay connected.

### Continue on another device

From chat, choose **Open machine workspace** in the command palette, then **Continue on another device**, and select another device paired with the same host. Review the conversation, open file and preview before sending. Draft text is optional, and attachments stay on the original device.

On the second device, select the same host on the machine map and choose **Incoming workspaces**. Opening a workspace never sends a message. The host keeps the handoff in memory for up to an hour.

Use **Catch up** to read recent replies, check command output and review pending approvals. To move the thread itself to a different computer, see [Continue a thread on another machine](#continue-a-thread-on-another-machine).

## T3 Connect

T3 Connect links your host to your other devices without router port-forwarding. When a device can reach the host over your LAN or Tailscale, the desktop and mobile apps connect directly instead, which is faster and allows attachments up to 2 GB. This needs no setup. On Windows, allow codeQomposer when Windows Firewall asks.

- **Desktop host**: Open **Settings → Connections → Sharing and access**, sign in, and turn on **T3 Connect** (note: closing the desktop app's last window stops its local server—use the [background service](./background-service.md) for unattended access).
- **CLI / headless host**: Run `t3 up` (or `t3 connect` / `t3 up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `t3 status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Connections**. A removed environment stays removed on that device until you add it again or sign out.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
t3 connect --for you@example.com
```

Save the code the command prints. You can close the terminal. In the desktop app, click the T3 Connect notification to review the request. The machine supplies its own name. Only select **Add machine** if the code matches the one you saved. The background service connects it automatically.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → T3 Connect join requests**.

To review pending requests on any signed-in device, open your account menu → **T3 Connect**. Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

Run `t3 connect request status` to check progress or `t3 connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Connections**, run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Connections → Sharing and access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `t3 auth connect-device approve <code>`. Revoke devices anytime in **Settings → Connections → Sharing and access** or `t3 auth connect-device revoke <code>`.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Connections → Sharing and access → Network access** (restarts desktop), then choose **Create link** and share an address the other device can reach. With Network access and Tailscale HTTPS both off, you get only a code. Enter it with an address that reaches this machine, under **Settings → Connections → Connect a machine** on a computer or **Settings → Environments → Add environment** on a phone. The Windows app tries port 3873 first, then the next available port. If you saved a LAN address with port 3773, replace it with the port the app shows. Tailscale HTTPS addresses stay the same.
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL. The **App link** (`codeqomposer://pair`) opens codeQomposer desktop. The **Compatibility link** (`t3code://pair`) is for T3 Code and other apps that support it, so it may not open on every phone. On a phone, scan the QR code or open the pairing URL.
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). codeQomposer learns LAN and Tailscale routes from any host that has T3 Connect or network access on. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. Reorder or add routes in **Settings → Connections** (**Add route**). **Permissions** beside a machine's routes shows what your current connection can do there.

Routes codeQomposer finds for a machine you added through T3 Connect still sign in through T3 Connect, so they stop working within an hour if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the machine runs a codeQomposer version that supports it; update the machine if you don't see it. The host then lists this device under **Settings → Connections → Sharing and access** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Connections → Sharing and access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled. codeQomposer never replaces a route it cannot confirm is its own. If the HTTPS port is in use, or still points to a stopped server, choose a different port, such as 8443. After an update, this can be codeQomposer's own old route. When it looks like one, choose **Reclaim port** to keep the same address and your saved links. Another app that uses the same local port, such as T3 Code, would lose the route, so check the port shown first. If you are sure nothing needs another stopped route, remove it with `tailscale serve --https=443 --set-path=/ off` and turn Tailscale HTTPS on again.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Connections → Working across machines → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

codeQomposer learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Install the web app on your phone

Open your paired computer's private HTTPS address in the phone browser. Choose **Install app** in
the Projects drawer or **Settings → About**. On iPhone or iPad, open the address in Safari and
choose **Share → Add to Home Screen**. If the installed app asks to pair again, create a fresh
link on the host. Keep the computer awake and connected. Your projects and agents run there.

In Team Chat, tap **+** while the keyboard is open to choose a recipient, show the room or stop
the team. Tap a teammate to see their details.

## Phone alerts

codeQomposer in your phone's browser can notify you when an agent needs approval, has a question, finishes or fails, even with the app closed and the phone locked. On Android:

1. Set up a private HTTPS address for your computer, such as [Tailscale HTTPS](#tailscale-https). Alerts don't work over plain HTTP.
2. On the computer, choose **Create link** in **Settings → Connections → Sharing and access**, and open the link in Chrome on the phone.
3. In Chrome's menu, choose **Add to Home screen**, then **Install**, and open codeQomposer from the home screen.
4. Open **Settings → General → Notifications**, turn on **Alerts when the app is closed** and allow notifications. **Send a test** checks that they arrive.

An alert says what happened and names the project, plus the conversation if you renamed it or a title model named it. Otherwise, as with Local naming or a title copied from your message, it says "A conversation", so your messages, commands and file paths never reach the lock screen. Tap it to open the conversation. codeQomposer tries to skip the conversation you are looking at, but an alert for it can still arrive. Turn off **Also when an agent finishes** to hear only about approvals, questions and failures. If you turn alerts off while your computer can't be reached, the device may still get some until it reconnects, and the setting says so.

Your computer must be awake and online. Alerts pass through your browser's push service encrypted, so it cannot read them, and they cover only the computer that serves the page. They stop when the phone's pairing is revoked or expires. Pair again and open codeQomposer to get them back. On iPhone or iPad, add codeQomposer to the Home Screen before turning alerts on.

## Desktop-managed SSH

> **Not in the Windows beta:** SSH and WSL remote runtimes need a published command-line build.

In the desktop app, open **Settings → Connections → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). codeQomposer downloads its runtime to `~/.t3/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Connections → Sharing and access** or `t3 auth session revoke <id>`.
- If you open the codeQomposer app on the host itself while a server started over SSH uses the host's default codeQomposer home, the app stops that server and uses the home, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer version is left running, and the app explains how to stop it. On Windows the app does not take the home over.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Connections → Sharing and access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Floating preview**: Sits beside the chat when there is room. Otherwise it starts minimized above the conversation; choose **Show preview**, or **Pop into separate window** to keep watching over other apps.
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: codeQomposer lists listening ports from your terminals and agents as `http://localhost:<port>` (set the **Address** on the project action that starts the server for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the codeQomposer server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two codeQomposer machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Connections → Working across machines → Linked environments → Link** (or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Advanced → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Connections → Sharing and access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update codeQomposer on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update codeQomposer on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Connections → Sharing and access → Paired clients** or via `t3 auth --help`. With more than one environment connected, choose one beside **Showing access for** first.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `t3 connect unlink` / `t3 connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Local environment** under **This machine** in **Settings → Connections** and choose **Restart and turn off** to run the desktop app with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
