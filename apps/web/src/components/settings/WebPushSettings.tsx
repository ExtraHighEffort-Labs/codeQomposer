import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId, useState } from "react";

import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { primaryServerConfigAtom, serverEnvironment } from "../../state/server";
import {
  disableWebPush,
  enableWebPush,
  sendWebPushTest,
  setWebPushCompletions,
  webPushSupport,
} from "../../webPush";
import {
  DEFAULT_WEB_PUSH_PREFERENCE,
  WEB_PUSH_STORAGE_KEY,
  WebPushPreference,
  type WebPushProblem,
  webPushStatusAtom,
} from "../../webPushState";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Phone and browser alerts from the server that serves this page. */
export function WebPushSettings() {
  const environmentId = usePrimaryEnvironmentId();
  const config = useAtomValue(primaryServerConfigAtom);
  // The desktop app has its own notifications.
  if (isElectron || environmentId === null) return null;
  if (config?.environment.capabilities.webPush !== true) return null;
  return <WebPushRows environmentId={environmentId} machine={config.environment.label} />;
}

function WebPushRows({
  environmentId,
  machine,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()("phone-alerts");
  const environment = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  const status = useAtomValue(webPushStatusAtom);
  const permitted = useAtomValue(serverEnvironment.webPushSubscribe.permissionAtom(environmentId));
  const [preference] = useLocalStorage(
    WEB_PUSH_STORAGE_KEY,
    DEFAULT_WEB_PUSH_PREFERENCE,
    WebPushPreference,
  );
  const [test, setTest] = useState<{ readonly problem: WebPushProblem | null } | "sending" | null>(
    null,
  );
  const noteId = useId();
  const support = webPushSupport();
  const connected = environment?.connection.phase === "connected";

  const describe = (problem: WebPushProblem) => {
    switch (problem.kind) {
      case "not-allowed":
        return gt`Notifications aren't allowed yet. Turn this on and choose Allow.`;
      case "unreachable":
        return gt`Couldn't reach the server. Try again once this device is connected.`;
      case "forbidden":
        return gt`This signed-in link doesn't have permission for alerts. Pair this device again with a link that does.`;
      case "browser":
        return gt`This browser couldn't set up alerts. Check its notification settings and try again.`;
      case "server":
        return problem.detail;
    }
  };
  const blocker =
    support === "needs-https"
      ? gt`Alerts need an HTTPS address, such as Tailscale HTTPS.`
      : support === "add-to-home-screen"
        ? gt`On iPhone or iPad, add codeQomposer to your Home Screen first, then turn this on there.`
        : support === "unsupported"
          ? gt`This browser can't receive alerts while the app is closed.`
          : status.permission === "denied"
            ? gt`Notifications are blocked. Allow them for this site in your browser or app settings, then try again.`
            : !connected
              ? describe({ kind: "unreachable" })
              : !permitted
                ? describe({ kind: "forbidden" })
                : null;
  const on =
    preference.on &&
    support === "supported" &&
    status.permission === "granted" &&
    (status.problem === null || status.problem.kind === "unreachable");
  // Off here, but the server has not confirmed it.
  const leftover =
    !preference.on && preference.endpoint !== undefined && !(status.removing && connected);
  const note = leftover
    ? gt`This device may still get alerts until the server is reached.`
    : (blocker ?? (status.problem ? describe(status.problem) : null));

  return (
    <>
      <SettingsRow
        {...setting}
        devicePreference
        description={
          <>
            {gt`A notification when an agent needs approval, has a question, finishes or fails, even with codeQomposer closed.`}
            {environments.length > 1
              ? ` ${gt`Only for conversations on ${{ environment: machine }}.`}`
              : null}
          </>
        }
        status={
          note ? (
            <p id={noteId} role="status" className="mh-set-general-problem">
              {note}
            </p>
          ) : null
        }
        control={
          <Switch
            checked={on}
            disabled={status.busy || (!on && blocker !== null)}
            aria-label={setting.title}
            aria-describedby={note ? noteId : undefined}
            onCheckedChange={(checked) => {
              setTest(null);
              void (checked ? enableWebPush(appAtomRegistry) : disableWebPush(appAtomRegistry));
            }}
          />
        }
      />
      {on ? (
        <>
          <SettingsRow
            title={gt`Also when an agent finishes`}
            devicePreference
            control={
              <Switch
                checked={preference.completions}
                disabled={status.busy}
                aria-label={gt`Also when an agent finishes`}
                onCheckedChange={(checked) =>
                  void setWebPushCompletions(appAtomRegistry, Boolean(checked))
                }
              />
            }
          />
          <SettingsRow
            title={gt`Test alert`}
            devicePreference
            status={
              test === null || test === "sending" ? null : (
                <p role="status" className={test.problem ? "mh-set-general-problem" : undefined}>
                  {test.problem ? describe(test.problem) : gt`Test sent to this device.`}
                </p>
              )
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={status.busy || test === "sending" || !connected}
                onClick={async () => {
                  setTest("sending");
                  setTest({ problem: await sendWebPushTest(appAtomRegistry) });
                }}
              >
                {gt`Send a test`}
              </Button>
            }
          />
        </>
      ) : null}
    </>
  );
}
