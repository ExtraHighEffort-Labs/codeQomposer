import { type OrchestrationV2ProviderFailureClass } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_ADMIN_REQUEST,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { getMessages, msg, T, useGT } from "gt-react";
import { memo } from "react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { LiveRecovery } from "./LiveRecovery";
import { toastManager } from "../ui/toast";
import { CopyIcon } from "lucide-react";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { ExpandableText } from "../settings/ExpandableText";

export function copyAdminRequest() {
  void writeTextToClipboard(CHATGPT_WORKSPACE_ADMIN_REQUEST, {
    target: "admin request",
    unavailableMessage: msg("Clipboard API is unavailable while copying admin request."),
    failureMessage: msg("Failed to copy admin request to the clipboard."),
  }).then(
    async () => {
      const m = await getMessages();
      toastManager.add({
        type: "success",
        title: m(msg("Request copied")),
        description: m(msg("Send it to your workspace admin.")),
      });
    },
    async () =>
      toastManager.add({
        type: "error",
        title: (await getMessages())(msg("Could not copy the request")),
      }),
  );
}

export function getThreadErrorBannerMessage(error: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(error);
  } catch {
    return error;
  }
  if (typeof payload !== "object" || payload === null || !("error" in payload)) {
    return error;
  }
  const nestedError = payload.error;
  if (typeof nestedError !== "object" || nestedError === null || !("message" in nestedError)) {
    return error;
  }
  return typeof nestedError.message === "string" && nestedError.message.trim().length > 0
    ? nestedError.message
    : error;
}

export function getThreadErrorBannerKey(
  threadKey: string,
  error: string | null,
  source: string | null = null,
): string | null {
  return error === null ? null : `${threadKey}\u0000${source ?? ""}\u0000${error}`;
}

export function shouldShowThreadErrorBanner(
  threadKey: string,
  error: string | null,
  isDismissed: boolean,
): boolean {
  return getThreadErrorBannerKey(threadKey, error) !== null && !isDismissed;
}

const sessionDismissedThreadErrorBannerKeys = new Set<string>();

export function dismissThreadErrorBannerForSession(bannerKey: string | null): void {
  if (bannerKey !== null) {
    sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  }
}

export function isThreadErrorBannerDismissedForSession(bannerKey: string | null): boolean {
  return bannerKey !== null && sessionDismissedThreadErrorBannerKeys.has(bannerKey);
}

export const ThreadErrorBanner = memo(function ThreadErrorBanner({
  error,
  onDismiss,
  errorClass,
  errorCode,
}: {
  error: string | null;
  errorClass?: OrchestrationV2ProviderFailureClass | null;
  errorCode?: string | null;
  onDismiss?: () => void;
  onShowFailure?: (() => void) | undefined;
}) {
  const gt = useGT();
  if (!error) return null;
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const variant = errorClass === "usage_limit" || chatGptLimit ? "warning" : "error";
  const title = chatGptLimit
    ? gt`ChatGPT usage limit reached`
    : errorClass === "usage_limit"
      ? gt`Usage limit reached`
      : gt`Thread error`;
  const description = chatGptLimit ? (
    workspaceLimit ? (
      gt`You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits.`
    ) : null
  ) : (
    <ExpandableText text={error} collapsedText={getThreadErrorBannerMessage(error)} />
  );
  return (
    <div className="cq-recovery-thread" data-variant={variant}>
      <LiveRecovery
        role="alert"
        title={title}
        icon={chatGptLimit ? <OpenAI aria-hidden="true" /> : undefined}
        description={description}
        onDismiss={onDismiss}
        dismissLabel={gt`Dismiss error`}
        actions={
          workspaceLimit ? (
            <button type="button" className="cq-recovery-primary" onClick={copyAdminRequest}>
              <CopyIcon size={15} aria-hidden />
              <T>Copy request for admin</T>
            </button>
          ) : chatGptLimit ? (
            <ChatGptUsageButton variant="default" size="sm" />
          ) : null
        }
      />
    </div>
  );
});
