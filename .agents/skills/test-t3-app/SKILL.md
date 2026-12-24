---
name: test-t3-app
description: Verify codeQomposer web or desktop UI in the built-in Browser panel, recover pairing, or prepare isolated test fixtures. For native iOS or Android use test-t3-mobile.
---

# Verify web or desktop

Use only the built-in Browser panel. For native apps use test-t3-mobile.

1. **Isolate first.** Follow [Dev servers](../../../AGENTS.md#dev-servers) and [Test data](../../../AGENTS.md#test-data). Reuse this task's healthy isolated server or launch from the root (`vp run dev --no-seed` in an ordinary Windows worktree). Retain the session. Read actual ports and pairing URL from dev-runner output. Use meaningful projects and threads.
2. **Open the panel.** Call `preview_status`. If no tab is automatable, call `preview_open` even for `available: false` or `tabId: null`. A missing tab needs no user action. If tools are missing or opening fails or reports unavailable, explain the blocker and stop verification. Never install or switch automation systems.
3. **Pair your own tab.** Use `preview_navigate` once with the full startup URL reserved for testing. Never consume the user's link. For an expired or spent token follow [Pairing and sharing](../../../AGENTS.md#pairing-and-sharing) on the same server and tab. Use `preview_snapshot` and the panel's interaction tools.
4. **Verify.** Exercise the affected flow as a user would and capture proof. Look at the rendered layout, visual hierarchy and alignment, and iterate on anything awkward or unfinished before handing back. Keep credentials out of screenshots, commits and replies except the private link requested for sharing. Keep the server, state and panel during inspection and iteration. A turn ending does not trigger teardown. Follow the linked server rules to share or stop.

## Stream a turn

Follow [Verifying](../../../AGENTS.md#verifying) for provider costs. `Replay (dev)` streams recorded turns through the real adapter and orchestration for free. Its `showcase` scenario includes thinking, a plan, tool calls, approval and Markdown. Choose one method.

- Press `Ctrl+Alt+Shift+R` for the picker (GNOME may start recording).
- Use `preview_evaluate` with `window.t3dev.replay("showcase")`.
- From the root, target the isolated home with `node apps/server/src/bin.ts thread start --base-dir .t3 --provider devReplay --model showcase <project> "go"`. Adjust `.t3` if using a different home.
