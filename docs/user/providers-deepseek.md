# DeepSeek Harness

Run DeepSeek's own coding agent, [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh), in codeQomposer with your DeepSeek account. There is no command line tool to install first: codeQomposer sets it up and signs in for you.

## Set up DeepSeek Harness

1. On the Welcome page, click **Set up** next to **DeepSeek Harness**.
2. Wait for the install. It downloads DeepSeek Harness, its adapter and a private copy of Node.js, and takes about 900 MB of disk space.
3. Click **Open** and sign in to DeepSeek in your browser.

You can do the same in **Settings → Providers & models → DeepSeek Harness**.

- **Already have Harness?** codeQomposer uses a compatible copy where it is and never changes or removes it.
- **Signing in from another device**: after you approve, the browser ends on a page that does not load, because it points to the computer that runs codeQomposer. Copy its full address and paste it into codeQomposer.
- **Your data**: the sign-in, settings and conversations stay in `~/.dsh`. Installing, updating and removing never touch them. The sign-in is shared with every other Harness app on that computer, so **Sign out** signs those out too.

**Set up all** leaves DeepSeek Harness out until it is installed, because of the size.

## Billing

codeQomposer uses your DeepSeek account. Installing, checking and signing in never send a prompt.

API keys are charged for every request, separately from your account, so codeQomposer does not use one it finds. If the only thing on the computer is a key, the provider says so and waits. Sign in with your account, or turn on **Allow API key billing** in the provider's **Account settings**. Nothing switches from one to the other by itself.

## Access modes

Harness decides what needs your approval, so two modes work differently from most providers:

| Mode                  | What happens                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Supervised**        | Asks before changing files. Commands run without asking in a read-only sandbox.                                      |
| **Auto-accept edits** | Changes files in the project without asking. Commands run without asking in a sandbox that can write in the project. |
| **Full access**       | Commands and edits run without asking and without a sandbox.                                                         |

The sandbox limits what a command can change on your computer. It does not stop a command from reading files outside the project or using the network. Choose another provider if you want to approve every command.

**Windows folder permission.** In **Auto-accept edits**, your Windows account needs **Full control** of the project folder. **Modify** is not enough, and folders outside your user folder, such as `C:\Dev`, often grant only that. Commands then fail before they start, or DeepSeek asks for full access each time. The app shows the exact command that grants the permission. You can also move the project into your user folder, or choose another mode. In this mode Harness changes the folder's Windows permissions, and they stay changed afterwards.

## What is limited

Open the provider in Settings and look under **What works** for what your installed version can do. In general:

- DeepSeek Harness does not write conversation titles or commit messages. codeQomposer uses another provider for those when one is ready.
- DeepSeek V4 Pro reads text only. Use DeepSeek V4.1 Flash for images.
- A copy made from an earlier message carries the conversation but starts with default settings.

## Update or remove

Open the provider in Settings. **Update**, **Reinstall** and **Remove downloaded runtime** are next to the version. If an update fails, the version you had keeps working. An adapter update does not download Harness again.

## Troubleshooting

- **The install stopped**: the message says why, such as no connection, too little disk space or a file held by antivirus software. Fix that and click **Retry installation**.
- **A path is too long (Windows)**: move the codeQomposer home folder closer to the drive root, or turn on long paths in Windows.
- **Commands fail in Auto-accept edits (Windows)**: see the folder permission under [Access modes](#access-modes).
- **It asks you to sign in again**: another Harness app signed out or switched accounts. Sign in again.
- **Use your own copies**: set **Adapter path** or **DeepSeek Harness folder** under **Runtime**. Empty means automatic.

The adapter comes only from its [official releases](https://github.com/ExtraHighEffort-Labs/deepseek-harness-acp), and codeQomposer checks every download. The npm package with the same name is a different project.
