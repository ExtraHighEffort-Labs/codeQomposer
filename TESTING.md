# Give the timer five minutes

Can you get from a question to a reviewed fix without hunting for a chat? Try it with **Setlist**, a tiny rehearsal timer that goes one second past zero. The most useful thing you can tell us is the first moment you had to guess what to do.

**Just looking?** Try [the illustrated example](https://extrahigheffort-labs.github.io/codeqomposer/#demo). It runs in your browser without a sign-in or model requests. The steps below use the Windows app and your provider account. Answers and approval prompts can vary.

## 1. Install the Windows x64 beta

Use a test Windows account or a spare machine if possible. You’ll need Git, an installed and signed-in coding agent such as Codex or Claude Code, and Node.js 22 or newer for this exercise. Your provider’s charges and usage limits apply. Use a fresh folder with no credentials, personal data or customer code.

**Already used a preview?** Finish active work, quit the old app and [back up both data folders](./docs/user/install.md#upgrade-from-an-earlier-build). In-app rollback from 0.2.3 to 0.2.2 is unavailable. Test migration with a disposable copy. Confirm that the new version opens the copied conversations and connections, that the original files stay unchanged and that a second launch preserves new edits.

1. Follow the [Labs Windows beta link](https://extrahigheffort-labs.github.io/codeqomposer/#beta) to the tagged prerelease. Download the x64 Setup file and `SHA256SUMS.txt` from that release into a new folder.
2. Open PowerShell in the download folder. Check that the filename and all 64 characters of its SHA-256 match both the corresponding line in the checksum file and the value on Labs.

```powershell
Get-ChildItem -File -Filter 'codeQomposer-Setup-*-x64.exe' | Get-FileHash -Algorithm SHA256 | Format-List
Get-Content -LiteralPath .\SHA256SUMS.txt
```

3. Stop on a mismatch or an unexpected warning. A checksum checks file contents. It cannot establish the publisher’s identity. Check the signing note for your release and follow the security policy on your PC. Leave Windows protections enabled.
4. Run Setup as your normal user, then open **codeQomposer** from Start. If your agent isn't detected, verify that its CLI works with your own sign-in and restart the app. Never paste a key or sign-in code into a bug report.

## 2. Reproduce the bug

1. [Download Setlist](https://extrahigheffort-labs.github.io/codeqomposer/setlist.zip). Extract it into a fresh folder. Open `index.html` in your browser. Press **One second** three times. You should see **−00:01**.
2. Open PowerShell in the extracted **Setlist** folder, alongside `timer.js`. Save a local starting point and run the tests. Nothing needs to be pushed.

```powershell
git init
git add index.html timer.js timer.test.js README.md
git -c user.name=Tester -c user.email=tester@example.invalid commit -m "Start Setlist"
node --test
```

Expect **two passes and one failure**. If you get something else, tell us which step differed.

## 3. Ask for one change

Add the Setlist folder to codeQomposer and start a **New chat**. Pick your signed-in agent. Check the permission selector **before sending anything**. It may start at **Auto**, or at **Full access** in older versions. Choose **Supervised**. If your agent doesn't offer it, stop here and tell us which agent you picked.

> The countdown can go below zero. Show me why and wait for my approval. Then fix only timer.js so the timer stops at zero. Leave the tests unchanged.

While the agent works, open **Conversations**. When it needs a decision, look in **Needs you**. Can you tell what it's asking without reopening every chat? An agent may answer in plain text instead of raising an approval. Either outcome is useful feedback. Review each edit and command before allowing it. Decline anything outside the exercise. A connected agent can send code, prompts and tool output to its provider.

## 4. Review the result

Open **Changes** beside the chat. The only file changed should be `timer.js`. The countdown should stop at zero without changing the tests. Check it yourself in PowerShell.

```powershell
git status --short
git diff -- timer.js
node --test
```

All **three tests** should pass. Refresh the timer and press **One second** three times. It should read **00:00**. Settle the chat, open **History** and choose **Show settled** (the button may include a count). Find Setlist, then **Unsettle** it. Can you see your work again?

## Optional checks for 0.2.3

Use a disposable project and sample files. Ask before sending anything that uses a paid provider.

- Toggle the sidebar with **Ctrl+B**. Check that you can find your projects, **Needs you** and **PRs & Issues**.
- In [Studio Room](./docs/user/knowledge-and-tickets.md#talk-to-the-team-in-studio-room), choose a recipient, attach a sample screenshot and remove it before sending. If you revise a handoff, check that it updates the existing request.
- On a paired phone, [add the web app to the home screen](./docs/user/remote-access.md#install-the-web-app-on-your-phone). Reopen it and check that you can return to the same project. Keep the host awake and your pairing link private.

## 5. Tell us where you got stuck

[Send beta feedback](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new/choose). One sentence is enough to start, for example, “I settled Setlist and looked for it under Working before I found History.”

Include the app and Windows versions, agent name, permission mode, step, expected result and actual result. Public issues are visible to everyone. Leave out private paths, prompts, repository names, credentials, logs and unedited screenshots. For a suspected vulnerability, [report privately](SECURITY.md).

When you finish, stop active tasks and quit the app. Keep the test folder if you want to reproduce an issue. To remove the app, use Windows Settings → Apps. Avoid deleting shared profile folders or installing an older build unless the release notes cover that path.
