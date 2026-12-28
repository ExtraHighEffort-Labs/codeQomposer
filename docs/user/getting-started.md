# Start a conversation

Open a project and choose **New chat**. Select the agent and model you want to use, check the permission mode, then type your request and send it.

For a first turn, try “Explain how this project starts, and tell me which files control the home page. Leave the files unchanged.” To make a change, describe it in a follow-up. The agent uses the permissions you selected.

Watch the reply and tool output in the conversation. If the agent needs a decision, answer in chat or open **Conversations → Needs you** to see outstanding requests across projects. When the agent edits files, open **Changes** to inspect the diff.

See [Messages and context](./composer.md) for attachments and follow-ups, or [Permission modes](./permission-modes.md) to choose what the agent can do.

## Choose your features

New machines start in **Code** with projects, files, changes and automatic Preview. Choose individual features on Welcome or in **Settings → Features**. **Start focused** hides all optional areas. **Enable all** shows them. Upgrading an existing machine keeps its tools visible.

To bring back a hidden feature, search for it in Settings or with **Ctrl+K** and choose **Enable**. These choices apply to the connected machine. Hiding a feature keeps saved work and existing access in place. To stop schedules, pause them in Automations. To remove an agent’s access to project notes, change the project’s vault mappings.

## Get help

Open **Help → Support and downloads**, **Settings → About** or Welcome's **Support and build information** for the installed version, build and agent readiness. If a CLI is missing, use **Set up** beside it, or **Agent settings**, to check its executable path. If it needs authentication, connect the existing account and recheck its status from Welcome. Opening these screens sends no model request.

Beside **Diagnostic file**, select **Preview diagnostic file** to see the exact JSON before saving. **Save diagnostic file** writes a local copy. It contains build information and normalized status codes; it excludes account labels, raw CLI errors, credentials, prompts, repository files and conversation contents. Inspect it before sharing it with someone who is helping you, or attaching it to an [issue](https://github.com/ExtraHighEffort-Labs/codeQomposer/issues). **Privacy and data** explains local storage, optional receivers and when provider requests use the network.
