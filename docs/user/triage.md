# Triage an issue

Let your own coding agent investigate a codeQomposer problem—reading local logs/state, inspecting the source for your installed version, checking known issues, and helping draft a [GitHub issue](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues). The agent always asks before applying fixes or posting anything.

## In the app

Open the command palette (`Cmd/Ctrl+K`) and run **Triage an issue**. A no-project thread opens on the active machine with the triage playbook attached—pick any provider, describe the problem, and send.

## Report it yourself

Choose **Report an issue** beside Settings, or find it in the command palette, to write a short public report without an agent. You see the exact text before anything is sent, including a few lines about your app and system that you can switch off. Logs and screenshots are never attached.

With GitHub connected in **Settings → Source Control**, the report is posted from codeQomposer as that account. Otherwise it opens on GitHub in your browser with the report filled in, and you submit it there. Report security problems [privately](https://github.com/ExtraHighEffort-Labs/codeQomposer/security/advisories/new) instead.

## In a terminal

> **Not in the Windows beta:** codeQomposer adds no `t3` command to your PATH, and `npx t3` runs T3 Code's own package, not codeQomposer.

If the app will not start, open an [issue](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new/choose) with what the startup window reports.
