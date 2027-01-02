# Updating codeQomposer

**Settings → General → Updates** shows how your copy gets newer:

- **App updates**: the app finds and downloads new releases, and installs one when you say so.
- **Installed by hand**: the app does not update itself. You download and run each new installer.

**Upgrading to 0.2.3?** Quit codeQomposer and [back up both data folders](./install.md#upgrade-from-an-earlier-build)
before installing. The database changes in this version prevent in-app rollback to 0.2.2.
After backing up, reopen 0.2.2 to check for the signed offer.

For a beta from before 0.1.0, [migrate your old profile](./install.md#upgrade-from-an-earlier-build)
with a manual installation. Portable ZIPs always need a manual update.

## Update from the app

This applies to copies that show **App updates**. The app checks for a new release shortly after it
starts and about once an hour. The update button at the foot of the sidebar offers what it finds, and
Settings has the same controls.

1. Choose **Download**. A computer that is almost always on, on a connection that is not metered, may
   already have downloaded the release.
2. Choose **Restart to update** when it suits you. Nothing installs until you do.
3. If chats are working, the app says how many. Restarting stops them. Choose **Wait** to let them
   finish or **Restart now** to go ahead. It also says so if a restart would lose unsaved work, such as
   file edits or answers you have not sent.

Once you are on 0.2.3, the next offer includes **What’s new** on the desktop and in a paired browser.
Choose **Later** to hide the banner for that version. Reopen it from **Settings → About** or search
for **Review update** with **Ctrl+K**. Updating from a paired browser restarts the host computer’s
app. Only do this if you maintain that host. Let active chats finish and save changes first.

Each update is signed. The app checks the signature before it offers a release, and checks the
downloaded installer again before it runs. If a check fails, the update is not used, Settings says
so, and your current version keeps working. The signature is codeQomposer's own. The installer still
has no Windows code signature.

If an update keeps failing, install the release by hand as described next. If your organization
manages this computer, it may have [turned updates off](./managed-policy.md#updates).

## Update by hand

This works for every copy.

1. Download the new installer and `SHA256SUMS.txt` from its page on
   [Releases](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases) and compare the hash, as
   described in [Install codeQomposer](./install.md#download-and-verify).
2. Let running agents finish, answer pending requests, and save any unsent work.
3. Quit codeQomposer, run the new setup, and open **Start → codeQomposer**. You can also use
   **Settings → About → Review update**, as [Install](./install.md#upgrade-from-an-earlier-build)
   describes.

Either way, your projects and conversations stay in place.

## Go back to the previous build

Use **Settings → About → Roll back** to check compatibility. Keep the current build if rollback is blocked.
[Roll back](./install.md#roll-back-to-the-previous-build) explains the checks. An update from the app
keeps the new installer on this PC, about 200 MB, so the build you came from is available only if its own installer
was already kept. If it was not, the app tells you before it restarts.

## Continue conversations after restarts

**Settings → Advanced → Updates and restarts → Continue conversations after restarts** is on by default. After a crash, a reboot or a new build, once codeQomposer starts again, supported active threads resume on their own, and threads waiting on subagents or monitors are woken and told that background work stopped.

- Threads waiting for your approval, answer or secret, and archived, snoozed or settled threads, are not resumed.
- After three crash recoveries in a row of an unfinished turn, the thread waits for your next message.
- Terminal commands can still be interrupted.

## Update providers

**Settings → Providers & models** shows when an agent CLI, such as Codex or Claude Code, has a newer release.
**Update now** runs the installer that owns the CLI when codeQomposer can tell which one that is;
otherwise update the CLI with the tool you installed it with. Provider updates do not restart
running conversations: an existing session can keep using the previous CLI until it ends.

Turn on **Automatically update provider CLIs** in **Settings → Providers & models → Provider preferences** to install
compatible updates per environment when no agent is working or waiting for your approval. It is off by default and needs
**Check for provider updates** on the same page. A new release is installed once it has been out for a day, and a failed
update is retried once a day later.

The update button at the foot of the sidebar updates outdated providers on every connected machine at once, including an outdated
[Antigravity runtime](./providers-antigravity.md). Turn on **Provider update checks** in **Settings → Advanced → Updates and restarts**
to look for newer versions and model catalog updates.
