# Planned task execution

The authenticated server endpoint `POST /api/orchestration/planned-tasks` operates on an existing local project thread. Each thread has one versioned plan. Saving a revision replaces the current plan and keeps earlier revisions inspectable. Requests use codeQomposer's normal bearer session. Mutations require `orchestration:operate`; inspection requires `orchestration:read`.

## Example

From a paired client, supply the server origin, session token and thread ID in the environment. These PowerShell requests save a plan, approve one task, start its execution and inspect the result.

```powershell
function Invoke-PlannedTask($fields) {
    $fields.threadId = $env:T3_THREAD_ID
    Invoke-RestMethod -Method Post -Uri "$env:T3_ORIGIN/api/orchestration/planned-tasks" `
        -Headers @{ Authorization = "Bearer $env:T3_SESSION_TOKEN" } `
        -ContentType "application/json" -Body ($fields | ConvertTo-Json -Depth 8)
}

$plan = Invoke-PlannedTask @{
    operation = "save"; previousRevision = 0; plan = "Document the local build"
    tasks = @(@{ id = "readme"; instructions = "Add the build command to README.md." })
}
$approved = Invoke-PlannedTask @{ operation = "approve"; revision = $plan.revision; taskId = "readme" }
$id = ($approved.approvals | Where-Object { $_.taskId -eq "readme" -and $_.status -eq "approved" })[-1].id
Invoke-PlannedTask @{ operation = "start"; approvalId = $id }
Invoke-PlannedTask @{ operation = "inspect"; revision = $plan.revision }
```

Use the last saved revision number for `previousRevision` on subsequent saves. Unknown approvals, stale revisions and task IDs outside the revision are conflicts. Duplicate Start returns the attempt's current snapshot. A held or uncertain attempt remains visible under its original approval ID.

## Admission and inspection

One approval authorizes one plain-text root turn. The server constructs its prompt from the saved plan and the selected task. It snapshots the thread's project, worktree, branch, cwd, model/options, runtime mode and interaction mode. codeQomposer schedules the message through its normal orchestrator. Only planned messages pass through the additional checks before provider session setup and final adapter submission. Workspace files, earlier conversation history and a provider's own configuration remain external inputs.

Saving a new revision, changing tracked thread settings or editing a queued task message invalidates the approval. The implementation holds attempts with attachments, changed task text or a different policy. codeQomposer may prepend identified conversation history. The recorded input includes that prefix and its length; the task portion must still exactly match the approved prompt. A rejected delivery can appear as a failed codeQomposer run while its harness approval is held. To use edited instructions, save them in a new revision and approve the task. To use changed settings, approve the current revision under those settings. A fresh approval has a new ID. Ordinary messages have their existing behavior.

External connectors are a project choice, `workflow.allowExternalConnectors`, read through `projectConnectorState` as `allowed`, `off` or `unset`. `ProjectService` saves it from `newProjectsAllowConnectors` (on by default) when a project is created, only while the project has no choice of its own, so changing that setting leaves existing projects alone. Unset means off, and so does a seed that could not be written or a settings file that could not be read. Once someone changes the setting, its value stays in `settings.json` even at the default, and `new-project-connectors.json` beside it keeps a copy for when an older build drops the key; `settings.json` wins wherever it holds a value, and an unreadable copy means off only where it does not. A save that writes a project's entry sends the entry it started from as `projectSettingsBase`, and `mergeProjectSettingsOverrides` keeps what changed in the meantime: an answer for several undecided projects never replaces a choice, and allowing connectors never replaces an off the person did not see. Turning one project off always applies. The approval snapshot records the resolved value, and a later change holds the approval like any other tracked setting. Planning and planned implementation run under that policy; with connectors off only Codex and Claude start, and any other agent fails the start with `planned_connectors_unsupported_agent`. Someone allows an existing project from the conversation, from Plans, from its workflow settings or on Settings > Connectors. Ordinary chat and Quick Edit do not use the choice.

The snapshot exposes the approval's status, linked codeQomposer `runId` and live `runStatus`. `requested` and `submitted` are structured JSON records. The latter captures the input at the adapter boundary, including the run attempt, model selection and resolved runtime policy. It is written before provider I/O. Adapter acknowledgement advances the status to `submitted`; completion comes from the run projection. Filesystem attribution and human review are separate.

Approval claims use a conditional SQLite update and deterministic message and command IDs. A temporary table identifies the active server database connection. Old authorizations cannot dispatch after a restart or restored snapshot. Missing execution history or an ambiguous send is exposed as `needs_reconciliation`. Inspect the repository and original codeQomposer run before explicitly authorizing fresh work. The dev seeder excludes harness approvals. Quick Chat and Quick Edit need no plan or approval.
