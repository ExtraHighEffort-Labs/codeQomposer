# ZCode

Run [ZCode](https://zcode.z.ai), Z.ai's coding agent, in codeQomposer with your GLM Coding Plan. codeQomposer sets it up and opens ZCode Desktop for the sign-in.

ZCode needs codeQomposer to run on a Windows computer with an x64 processor. You can use it from other devices connected to that computer.

## Set up ZCode

1. On the Welcome page, click **Set up** next to **ZCode**.
2. Wait for the install. The adapter is about 3 MB. If ZCode Desktop is missing, codeQomposer also downloads Z.ai's own installer, about 240 MB, and runs it for you.
3. Click **Open ZCode Desktop**. It opens on the computer that runs codeQomposer.
4. In ZCode Desktop, sign in to Z.ai and choose **Individual Coding Plan**. codeQomposer notices when you are done.

If you closed ZCode Desktop too early, click **Open ZCode Desktop again**. You can also set it up in **Settings → Providers & models → ZCode**.

- **Already have ZCode Desktop or the adapter?** codeQomposer uses a compatible copy where it is and never changes or removes it.
- **ZCode Desktop for all users or in your own folder?** The adapter does not find it there. Uninstall it, then install ZCode Desktop from [zcode.z.ai](https://zcode.z.ai) for your Windows user only, in the folder it suggests.
- **Your data**: the sign-in belongs to ZCode Desktop. Conversations stay in `~/.zcode-acp`. Installing, updating and removing never touch them.

## Billing

Conversations use the Individual Coding Plan you signed in to in ZCode Desktop. API keys are never used. Installing, checking and signing in never send a prompt.

Z.ai lists ZCode as a supported tool for the Coding Plan. It has not confirmed that this covers using ZCode from other editors such as codeQomposer, and it can limit a plan used outside supported tools. Read [Z.ai's plan terms](https://docs.z.ai/legal-agreement/subscription-terms) before you sign in.

To see what is left of your plan, allow **Usage access**. codeQomposer then asks Z.ai for it with your ZCode Desktop sign-in. This uses nothing of the plan, and you can turn it off again in the provider's settings.

## What is limited

Open the provider in Settings and look under **What works** for what your installed version can do. In general:

- Some controls need one exact version of ZCode Desktop, 4.2.0. With any other version ZCode still chats, but the controls for its worker agents, for worker isolation and for checks after changes are missing.
- A forked conversation gets its history from codeQomposer, and your files stay as they are. ZCode's own fork is not used, because it can undo changes in your project.
- ZCode does not write conversation titles or commit messages. codeQomposer uses another provider for those when one is ready.
- Team plans and BigModel accounts are not supported.

## Update or remove

Open the provider in Settings. **Update**, **Reinstall** and **Remove downloaded runtime** are next to the version. They cover the adapter only. ZCode Desktop updates itself, and you uninstall it in Windows like any other app.

If you installed the adapter with its own Setup, codeQomposer leaves it alone, also when it updates providers automatically. It tells you about a new version and shows the command to run. The adapter's own automatic updates stay as you set them.

## Change account or sign out

The account belongs to ZCode Desktop, so change it or sign out there. Then click **Check again** in the provider's settings.

## Troubleshooting

- **ZCode says you are not signed in**: open ZCode Desktop, check that you are signed in to Z.ai and that **Individual Coding Plan** is selected, then click **Check again** in the provider's settings.
- **ZCode Desktop did not open**: it opens on the computer that runs codeQomposer, not on the device you are holding. Start it there from the Start menu.
- **The install stopped**: the message says why. Fix that and click **Retry installation**.
- **Use your own copy**: set **Adapter path** under **Runtime** to your `zcode-acp.exe`. Empty means automatic.
