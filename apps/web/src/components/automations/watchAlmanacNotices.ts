import type { AnyRouter } from "@tanstack/react-router";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { getMessages, msg } from "gt-react";
import { getClientSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { readAlmanacPreferences } from "./AlmanacPreferences";

export function watchAlmanacNotices(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  environmentId: EnvironmentId,
) {
  let unsubscribe: (() => void) | undefined;
  let pending: Notification | undefined;
  let toast: ReturnType<typeof toastManager.add> | undefined;
  const clear = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    pending?.close();
    if (toast) toastManager.close(toast);
  };
  const session = environmentSession.sessionStateAtom(environmentId);
  const stop = registry.subscribe(
    session,
    (state) => {
      if (!sessionHasScope(state, AuthOrchestrationOperateScope)) {
        clear();
        return;
      }
      if (unsubscribe) return;
      const notices = serverEnvironment.scheduledTaskNotices({ environmentId, input: {} });
      let lastSkip: number | undefined;
      unsubscribe = registry.subscribe(notices, (result) => {
        if (result._tag !== "Success" || result.waiting) return;
        const { kind, taskId, at } = result.value;
        if (!readAlmanacPreferences()[kind].notify) return;
        if (kind === "skipped") {
          // A retry storm should produce one alert, even across webhook endpoints.
          const now = Date.parse(at);
          if (lastSkip !== undefined && now >= lastSkip && now - lastSkip < 30000) return;
          lastSkip = now;
        }
        const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
        const open = () => {
          if (!sessionHasScope(registry.get(session), AuthOrchestrationOperateScope)) return;
          void router.navigate({
            to: "/automations",
            search: {
              machine: environmentId,
              task: taskId,
              view: kind === "skipped" ? "webhook" : "overview",
            },
          });
        };
        if (hasNotificationSound(mode)) {
          void playNotificationSound("input", () =>
            hasNotificationSound(getClientSettings().notificationMode),
          );
        }
        void getMessages().then((m) => {
          // The connection may have lost access while the language loaded.
          if (!unsubscribe) return;
          const title =
            kind === "skipped"
              ? m(msg("Webhook delivery skipped"))
              : m(msg("Automation failed to start"));
          if (document.visibilityState === "visible" && document.hasFocus()) {
            if (inAppNotificationsEnabled) {
              if (toast) toastManager.close(toast);
              const id: ReturnType<typeof toastManager.add> = toastManager.add({
                type: kind === "skipped" ? "warning" : "error",
                title,
                actionProps: {
                  children: m(msg("View automation")),
                  onClick: () => {
                    toastManager.close(id);
                    open();
                  },
                },
              });
              toast = id;
            }
            return;
          }
          if (
            !hasDesktopNotifications(mode) ||
            typeof Notification === "undefined" ||
            Notification.permission !== "granted"
          )
            return;
          try {
            pending?.close();
            const notification = new Notification(title, {
              silent: true,
              tag: `automation:${environmentId}`,
            });
            pending = notification;
            notification.addEventListener("click", () => {
              notification.close();
              window.focus();
              void window.desktopBridge?.revealWindow().catch(() => undefined);
              open();
            });
          } catch {
            // Mobile browsers may expose Notification but require a service worker.
          }
        });
      });
    },
    { immediate: true },
  );
  return () => {
    stop();
    clear();
  };
}
