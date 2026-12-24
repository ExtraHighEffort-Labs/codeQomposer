<!--
Read CONTRIBUTING.md before opening a pull request. Solve one underlying problem.
Use a conventional commit title in plain language, such as "fix(web): new threads no longer spike CPU".
-->

## Problem

<!-- Explain the problem in a sentence or two. Include expected behavior and
reproduction steps or environment where relevant. -->

## Change

<!-- Explain how this fixes the problem. If it spans components or clients,
explain why those changes are needed for the same fix. Split independent fixes. -->

## Surfaces

<!-- For each line, say "done", or name what was left out and why. Delete this section
only when the change touches no client, contract or user-triggered capability. -->

- Web / desktop:
- Shared logic in `client-runtime`:
- Agents (MCP tool):

## Verification

<!-- Describe the focused tests or manual checks you ran and the observed results
for the changed behavior. State anything you could not check. "Tests pass" alone
is insufficient; repository-wide checks are not required.

For UI changes, include before/after screenshots, and a short recording when motion
or timing matters. Attach them to the pull request. Never commit them. -->

<!-- If you used an agent, end with the model and harness that did the work. -->
