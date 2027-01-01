# Muse Code

Run [Muse Code](https://dev.meta.ai/docs/muse-code) on your codeQomposer server. Muse Code is disabled by default.

## Set up Muse Code

1. Install Muse Code on the server machine and run `muse login` as the user running codeQomposer.
2. Open **Settings → Providers & models**, select the environment, enable **Muse Code** (set **Binary path** if not on `PATH`), and refresh provider status.

> Note: Provider status does not verify login—if you are signed out, turns fail until you run `muse login` on the host.

- **API key**: codeQomposer ignores inherited server `META_API_KEY`. To bill an instance via API key instead of `muse login`, add `META_API_KEY` under that instance's **Environment** (overrides the saved login).
- **Multiple instances**: Instances on the same host share `muse login` unless given their own `META_API_KEY`.
- **Updates**: In-app updates work when codeQomposer recognizes the Muse launcher; otherwise update Muse on the host manually.

## Models, permissions, and limitations

Muse can't enforce read-only access because its preapproved connectors can make changes without asking. Choose another agent for Read-only roles and independent Swarm reviews. You can still use Muse in Design mode on a chat that allows edits.

- **Models**: Reported by Muse on the host (refresh provider status after config changes). If a listed model fails with an access error, pick another or add an allowed ID with **Add custom model** under **Models**.
- **Permission modes**: **Supervised** asks before commands and edits; **Auto** uses Muse's own reviewer; **Full access** runs without approval prompts. **Auto-accept edits** is unavailable.
- **Skills**: Muse loads its own skills (`muse skills` on the host); they do not appear in the composer's `$` menu.
- **Forks & rewind**: Forking starts a new session with copied conversation context; conversation rewind is not supported.
- **codeQomposer tools**: Muse can use codeQomposer's MCP tools when reachable (turns continue without them if unavailable).
