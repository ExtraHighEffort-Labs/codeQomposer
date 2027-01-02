import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ProjectReleaseStartInput } from "./projectReleases.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";
import { ProviderInstanceMutation } from "./providerInstance.ts";
import { requiredScopesForServerSettingsPatch, ServerSettingsPatch } from "./settings.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.serverUpdateSettings]: AuthSettingsWriteScope,
  [WS_METHODS.projectsWriteFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsDrawIllustration]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.previewVersionSave]: AuthPreviewOperateScope,
  [WS_METHODS.previewVersionKeep]: AuthPreviewOperateScope,
  // Reads the layout of a live page, which only those who may operate it see.
  [WS_METHODS.previewFeedbackHints]: AuthPreviewOperateScope,
  [WS_METHODS.designEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.designSnapshot]: AuthOrchestrationOperateScope,
  // These start a browser to draw the page, as saving a version does.
  [WS_METHODS.designCaptureSnapshot]: AuthPreviewOperateScope,
  [WS_METHODS.designCaptureFrame]: AuthPreviewOperateScope,
  [WS_METHODS.designSaveToRepo]: AuthFilesystemWriteScope,
  [WS_METHODS.roleSave]: AuthSettingsWriteScope,
  [WS_METHODS.roleArchive]: AuthSettingsWriteScope,
  [WS_METHODS.roleOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.rolePropose]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleRead]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleChatReset]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleChatRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleMemorySave]: AuthOrchestrationOperateScope,
  [WS_METHODS.roleMemoryRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.studioSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.studioStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.knowledgeImport]: AuthSettingsWriteScope,
  [WS_METHODS.knowledgeWrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.knowledgeDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.headroomRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.headroomFocus]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketWalkthrough]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketSteer]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketTaskEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketTaskCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketReviewer]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketShare]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketSpecAccess]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketTransfer]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.ticketIntegrate]: AuthSourceControlWriteScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverUpdateServer]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpdateServerWithProgress]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCommitDesktopUpdate]: AuthEnvironmentMaintainScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  // Names the account's private repositories, which only those who may clone them need.
  [WS_METHODS.sourceControlListRepositories]: AuthSourceControlWriteScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlReportIssue]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.modelComparisonBase]: AuthSourceControlWriteScope,
  [WS_METHODS.modelComparisonReview]: AuthFilesystemReadScope,
  [WS_METHODS.modelComparisonApply]: AuthSourceControlWriteScope,
  [WS_METHODS.toolGuideList]: AuthOrchestrationReadScope,
  [WS_METHODS.toolGuideApply]: AuthProvidersManageScope,
  [WS_METHODS.toolGuideTest]: AuthOrchestrationOperateScope,
  [WS_METHODS.toolGuideAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.machineHandoffSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.machineHandoffInbox]: AuthOrchestrationReadScope,
  [WS_METHODS.machineHandoffDismiss]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSetStaged]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPreviewStaged]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCommitStaged]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksTestWebhook]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopToolCall]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.projectReleaseStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectAlertHook]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  // An alert names only what a session that reads threads may already see.
  [WS_METHODS.webPushGetKey]: AuthOrchestrationReadScope,
  [WS_METHODS.webPushSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.webPushGetSubscription]: AuthOrchestrationReadScope,
  [WS_METHODS.webPushUnsubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.webPushSendTest]: AuthOrchestrationReadScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);
const decodeRelease = Schema.decodeUnknownSync(ProjectReleaseStartInput);

const SettingsUpdate = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
});
// The client command and server middleware both authorize the decoded patch.
const decodeSettingsUpdate = Schema.decodeUnknownSync(Schema.toType(SettingsUpdate));

const requiredScopesForSettingsUpdate = (payload: unknown) => {
  const input = decodeSettingsUpdate(payload);
  const scopes = requiredScopesForServerSettingsPatch(input.patch);
  if (input.providerInstanceMutation === undefined) return scopes;
  return Object.values(input.patch).every((value) => value === undefined)
    ? [AuthProvidersManageScope]
    : [...new Set([...scopes, AuthProvidersManageScope])];
};

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.serverUpdateSettings && input !== undefined)
    return requiredScopesForSettingsUpdate(input);
  if (
    method === WS_METHODS.projectsWriteFile &&
    typeof input === "object" &&
    input !== null &&
    (("expectedContents" in input && input.expectedContents !== undefined) ||
      ("ifRevisions" in input && input.ifRevisions !== undefined))
  ) {
    return [AuthFilesystemWriteScope, AuthFilesystemReadScope];
  }
  // It saves the design in its thread, then draws and stores its pictures.
  if (method === WS_METHODS.designSnapshot) {
    return [AuthOrchestrationOperateScope, AuthPreviewOperateScope];
  }
  // The answer names the project files that already exist.
  if (method === WS_METHODS.designSaveToRepo) {
    return [AuthFilesystemWriteScope, AuthFilesystemReadScope];
  }
  if (method === WS_METHODS.roleSave || method === WS_METHODS.roleArchive) {
    return [
      AuthSettingsWriteScope,
      AuthOrchestrationOperateScope,
      AuthOrchestrationReadScope,
      AuthFilesystemWriteScope,
      AuthFilesystemReadScope,
    ];
  }
  if (
    method === WS_METHODS.roleOpen ||
    method === WS_METHODS.roleRead ||
    method === WS_METHODS.roleRefresh ||
    method === WS_METHODS.roleChatReset ||
    method === WS_METHODS.roleChatRestore ||
    method === WS_METHODS.roleMemoryRefresh ||
    method === WS_METHODS.rolePropose ||
    method === WS_METHODS.roleDecide ||
    method === WS_METHODS.studioSend ||
    method === WS_METHODS.studioStop
  ) {
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthFilesystemReadScope];
  }
  if (
    method === WS_METHODS.roleMemorySave ||
    method === WS_METHODS.knowledgeImport ||
    method === WS_METHODS.knowledgeWrite ||
    method === WS_METHODS.knowledgeDecide
  ) {
    return [
      ...(method === WS_METHODS.knowledgeImport ? [AuthSettingsWriteScope] : []),
      AuthOrchestrationOperateScope,
      AuthOrchestrationReadScope,
      AuthFilesystemWriteScope,
      AuthFilesystemReadScope,
    ];
  }
  if (method === WS_METHODS.machineHandoffSend) {
    return [AuthOrchestrationOperateScope, AuthAccessReadScope, AuthOrchestrationReadScope];
  }
  // The path is a credential that starts work when posted to.
  if (method === WS_METHODS.projectAlertHook) {
    return [AuthTerminalOperateScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.ticketWalkthrough) {
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthFilesystemReadScope];
  }
  if (method === WS_METHODS.projectReleaseStart) {
    const scopes: AuthEnvironmentScope[] = [
      AuthOrchestrationOperateScope,
      AuthOrchestrationReadScope,
      AuthTerminalOperateScope,
      AuthFilesystemReadScope,
      AuthFilesystemWriteScope,
    ];
    const stages = input === undefined ? undefined : decodeRelease(input).stages;
    if (stages?.publish || stages?.websitePr || stages?.uploadAsset) {
      scopes.push(AuthSourceControlWriteScope);
    }
    return scopes;
  }
  if (
    method === WS_METHODS.modelComparisonBase ||
    method === WS_METHODS.headroomRunNow ||
    method === WS_METHODS.headroomFocus ||
    method === WS_METHODS.ticketEdit ||
    method === WS_METHODS.ticketResume ||
    method === WS_METHODS.ticketSteer ||
    method === WS_METHODS.ticketTaskEdit ||
    method === WS_METHODS.ticketTaskCancel ||
    method === WS_METHODS.ticketReviewer ||
    method === WS_METHODS.ticketShare ||
    method === WS_METHODS.ticketSpecAccess ||
    method === WS_METHODS.ticketTransfer ||
    method === WS_METHODS.ticketClose ||
    method === WS_METHODS.modelComparisonApply ||
    method === WS_METHODS.modelComparisonReview ||
    method === WS_METHODS.toolGuideApply ||
    method === WS_METHODS.toolGuideTest ||
    method === WS_METHODS.toolGuideAnswer
  ) {
    return [CLIENT_GUARDED_RPC_SCOPES[method], AuthOrchestrationReadScope];
  }
  // Commits to the Lead's branch and then messages the Lead.
  if (method === WS_METHODS.ticketIntegrate) {
    return [
      CLIENT_GUARDED_RPC_SCOPES[method],
      AuthOrchestrationOperateScope,
      AuthOrchestrationReadScope,
    ];
  }
  if (method === WS_METHODS.vcsPreviewStaged || method === WS_METHODS.vcsCommitStaged) {
    return [CLIENT_GUARDED_RPC_SCOPES[method], AuthFilesystemReadScope];
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
