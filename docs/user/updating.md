# Updating codeQomposer

codeQomposer does not update itself. It has no update feed and no release channels. Each version is a
separate installer on [Releases](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases), and
you choose when to install it.

Releases are named like 0.0.034b, and the letter counts up before the number: 0.0.034c follows
0.0.034b, and 0.0.035a follows 0.0.034z. The files and tag use a longer form of the same number:
0.0.034b is `v0.0.34-myharness-b`.

## Update to a new build

1. Download the new installer and `SHA256SUMS.txt` from its release and compare the hash, as
   described in [Install codeQomposer](./install.md#download-and-verify).
2. Let running agents finish, answer pending requests, and save any unsent work.
3. Quit codeQomposer, run the new setup, and open **Start → codeQomposer**. You can also use
   **Settings → About → Review update**, as [Install](./install.md#upgrade-from-an-earlier-build)
   describes.

Your projects and conversations stay in place.

To go back, use the previous build's installer.
[Roll back](./install.md#roll-back-to-the-previous-build) explains the checks.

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
