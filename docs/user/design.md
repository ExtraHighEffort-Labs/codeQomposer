# Design a page before building it

Design lets an agent draw a page on a canvas beside the chat while your project stays as it is. When you like the result, you have it built in the project.

## Start

Turn on **Design** beside the model in the message box and say what you want, or press `Cmd+Option+G` (macOS) or `Ctrl+Alt+G` (Windows/Linux). The page starts blank and fills in section by section. A new design uses the `DESIGN.md` and `tokens.css` saved in your project, when it has them. To begin from a sample page instead, choose a starter in the **Design** tab.

Designs live outside your project. They are prototypes: links, forms and scripts do nothing.

## What the agent can touch

The icon beside the switch says how your project is protected:

- **Project locked** means the agent can read the project, but its own editing and shell tools can't change it.
- **Checked after each turn**: this agent can't be fully locked. codeQomposer refuses the changes it asks for, compares the project's Git files after each turn and tells you if any changed. It never undoes them for you.
- **Can't be checked: no Git**: the same, but the folder has no Git, so changes can't be spotted.

If the agent left something running from a **Code** message, Design asks you to wait or stop it first. A dev server or terminal you started yourself keeps running and can still change files.

### Use a reference tool

To look up examples with a tool such as Mobbin, add its HTTP server in **Settings → Tools & MCP**. Turn on **MCP gateway** in **Settings → Advanced → Labs**, then return to the server to sign in if needed.

The gateway checks which tools a server marks as read-only. The server runs outside the project lock, so only connect servers you trust.

Antigravity and other ACP agents can use verified read-only tools without prompting. For other external calls, choose **Allow once** or open **More approval options** to allow that server for this thread. A thread grant can include tools that change data on that server. It never grants access to local commands or file edits.

## Change it yourself

- Click words to select them and double-click to type.
- Drag an element to move it, or use **Move earlier** and **Move later** (`Alt` with the up and down arrows).
- **Tweaks** changes colors, sizes and fonts for the whole page.
- **Pin** freezes the page so you can click a spot or drag over an area and leave a note. Each number has its own color and the page stays visible under it. **Redact private info** is separate: it blacks out part of the picture before it is sent.

**Undo** and **Redo** apply to the draft. **Save version** keeps a named copy with a permanent number (D1, D2). Select a version to rename it or delete it with confirmation. Deleting a version leaves the draft and other versions intact. Versions the current build or a pending implementation needs are protected.

When the designer checks its own work and fixes it during the same turn, the picture and files update under the same number. Asking for a different direction or sending feedback starts a new version when the design changes.

The latest versions stay beside the draft. Choose **All** to search the rest, show only build references, or **Archive** old versions. Archiving tidies the list on this device only: links to the version still open it, and **Show archived** lets you bring it back.

## Build it

Choose **Implement in repo**. The chat switches to **Code** and the agent builds the page with your project's own components and styles. **Live preview 1 (from D2)** is the running page built from design D2.

In a chat that belongs to a Design role in **Agent Team**, **Implement in repo** sends the saved version to a teammate who can write code: whoever last sent work to this chat, or else the Lead Dev. That teammate gets its own copy of the version to build from and compare with, so later changes here don't affect the build, and this chat stays in **Design**. A teammate who is still working can't take a new design until they finish. Open the menu beside the button to choose another teammate or **Implement in this chat**.

If that teammate works with a Swarm, the same menu offers **Implement directly** and **Implement with Swarm**, here and on the design's card in Team Chat. The button itself always builds directly. Turn on **Pause after spec** first to review the plan before subagents start. Either way the build stays linked to the version, so **Compare** works. A project runs one Swarm at a time, so finish or cancel an open one first.

**Compare** lays the two over each other. **Live Tokens** in Preview changes your running app's style variables and saves them to your style file. **Approve** opens the commit, push or pull request step that fits your branch. **Back to Design** protects the project again.

If there’s no saved page yet, **Open in Preview** lets you enter the local address of the running app. Save the page to compare it with the design.

**View PR** opens the branch's pull request beside the chat. To use your browser, open the menu next to it and choose **Open on GitHub**. **Reply** keeps a draft beside the review comment. Escape saves it for later and **Cancel** discards it. **Fix with agent** puts the selected finding into a chat draft for you to review and send.

Design needs a wide screen. On a phone or tablet you can look at designs, but not change them.
