import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, plural, part } from "gt-react";
import { lazy, Suspense, useId, useRef, useState } from "react";

import { APP_VERSION } from "../../branding";
import { primaryServerConfigAtom, serverEnvironment } from "../../state/server";
import { PlanStateGlyph } from "../chat/PlanStateGlyph";
import { Button } from "../ui/button";
import { supportSnapshot } from "./betaSupport.logic";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const FirstLightBuildControls = lazy(() => import("../firstLight/FirstLightBuildControls"));

/** Which agents are ready, and a file about this build that a person can read before sharing. */
export function BetaSupport({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const windows = useAtomValue(primaryServerConfigAtom)?.environment.platform.os === "windows";
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const snapshot = supportSnapshot(
    APP_VERSION,
    import.meta.env.VITE_CODEQOMPOSER_BUILD_COMMIT,
    providers ?? undefined,
  );
  const off = snapshot.agents.filter((agent) => agent.status === "disabled").length;
  const reasons: Record<string, string> = {
    ready: gt`Ready`,
    cli_missing: gt`Its CLI was not found. Check the executable path.`,
    sign_in_required: gt`Not signed in. Connect the account you already have.`,
    sign_in_unverified: gt`Sign-in could not be confirmed. Check its status again on Welcome.`,
    probe_failed: gt`The readiness check failed. The agent's settings show the error.`,
    check_setup: gt`Something in its setup needs a look. Check it, then check again.`,
  };
  const names: Record<string, string> = {
    claudeAgent: "Claude",
    codex: "Codex",
    openCode: "OpenCode",
    other: gt`Other agent`,
  };
  return (
    <SettingsSection
      id="support"
      title={gt`Support`}
      description={gt`What this build can reach now. Opening this page sends no model request.`}
    >
      {snapshot.agents.length === 0 ? (
        snapshot.agentStatus === "unavailable" ? (
          <div className="mh-set-empty">
            <b>
              <T>Agent status is unavailable</T>
            </b>
            <T>Check the connection to this environment, then come back.</T>
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/settings/connections" replace />}
            >
              <T>Open Connections</T>
            </Button>
          </div>
        ) : (
          <div className="mh-set-empty">
            <b>
              <T>No agents yet</T>
            </b>
            <T>Set one up in agent settings and its status shows here.</T>
          </div>
        )
      ) : null}
      {snapshot.agents.map((agent, index) => {
        if (agent.status === "disabled") return null;
        const provider = providers?.[index];
        const name = provider?.displayName ?? names[agent.agent] ?? agent.agent;
        const ready = agent.status === "ready";
        return (
          <div key={provider?.instanceId ?? index} className="mh-set-item">
            <PlanStateGlyph state={ready ? "passed" : "needsAttention"} />
            <span className="mh-set-item-body">
              <span className="mh-set-item-title">{name}</span>
              <span className="mh-set-item-note">{reasons[agent.status]}</span>
            </span>
            {ready || !provider ? null : (
              <span className="mh-set-item-end">
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt`Set up ${{ agent: name }}`}
                  render={
                    <Link
                      to="/settings/providers"
                      search={{ environmentId, instanceId: provider.instanceId }}
                      replace
                    />
                  }
                >
                  <T context="verb, opens an agent's settings">Set up</T>
                </Button>
              </span>
            )}
          </div>
        );
      })}
      {off > 0 ? (
        <p className="mh-set-hint">
          {gt`${plural(
            { count: off },
            {
              one: part`${{ count: off }} agent is turned off, in its settings or by your administrator.`,
              other: part`${{ count: off }} agents are turned off, in their settings or by your administrator.`,
            },
          )}`}
        </p>
      ) : null}
      <SettingsLinkItem
        to="/settings/providers"
        title={gt`Providers & models`}
        note={gt`Accounts, executables and sign-in for every agent.`}
      />
      <SettingsLinkItem
        to="/settings/diagnostics"
        title={gt`Diagnostics`}
        note={gt`Processes, resource use and logs on this environment.`}
      />
      <SettingsRow
        {...setting("welcome-page")}
        description={gt`Check agent readiness and open a repository.`}
        control={
          <div className="mh-set-general-actions">
            {windows ? (
              <Button size="sm" variant="outline" render={<Link to="/welcome" hash="details" />}>
                <T>All setup options</T>
              </Button>
            ) : null}
            <Button size="sm" variant="outline" render={<Link to="/welcome" />}>
              <T>Open Welcome</T>
            </Button>
          </div>
        }
      />
      {window.desktopBridge?.reviewFirstLightBuild ? (
        <Suspense fallback={null}>
          <FirstLightBuildControls environmentId={environmentId} />
        </Suspense>
      ) : null}
      <DiagnosticFile contents={JSON.stringify(snapshot, null, 2) + "\n"} />
    </SettingsSection>
  );
}

function DiagnosticFile({ contents }: { contents: string }) {
  const gt = useGT();
  const [preview, setPreview] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const previewId = useId();
  return (
    <SettingsRow
      id="diagnostic-file"
      title={gt`Diagnostic file`}
      description={gt`This build and the agent status above. It leaves out raw errors, credentials, prompts, source files and conversations.`}
      control={
        <Button
          ref={opener}
          size="sm"
          variant="outline"
          aria-expanded={preview !== null}
          aria-controls={preview === null ? undefined : previewId}
          onClick={() => setPreview(contents)}
        >
          <T>Preview diagnostic file</T>
        </Button>
      }
    >
      {preview === null ? null : (
        <div id={previewId}>
          <pre
            className="mh-set-general-file"
            role="region"
            tabIndex={0}
            aria-label={gt`Diagnostic file`}
          >
            {preview}
          </pre>
          <div className="mh-set-general-actions">
            <Button
              size="sm"
              render={
                <a
                  download="codeQomposer-diagnostics.json"
                  href={"data:application/json;charset=utf-8," + encodeURIComponent(preview)}
                />
              }
            >
              <T>Save diagnostic file</T>
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                opener.current?.focus();
                setPreview(null);
              }}
            >
              <T>Close preview</T>
            </Button>
          </div>
        </div>
      )}
    </SettingsRow>
  );
}
