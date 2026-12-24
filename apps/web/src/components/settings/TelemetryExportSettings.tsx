import { useAtomValue } from "@effect/atom-react";
import type { OtlpEndpointCheckResult, OtlpSignal, ServerObservability } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { msg, T, useGT, useMessages, Var, mSource } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings } from "./useScopedSettings";
import { SettingsSection } from "./settingsLayout";
import { SettingsScopeNotice } from "./SettingsScopeNotice";

const SIGNALS = [
  {
    key: "otlpTracesUrl",
    sourceKey: "otlpTracesSource",
    variableKey: "otlpTracesVariable",
    label: msg("Traces endpoint"),
    signal: "traces",
  },
  {
    key: "otlpMetricsUrl",
    sourceKey: "otlpMetricsSource",
    variableKey: "otlpMetricsVariable",
    label: msg("Metrics endpoint"),
    signal: "metrics",
  },
  {
    key: "otlpLogsUrl",
    sourceKey: "otlpLogsSource",
    variableKey: "otlpLogsVariable",
    label: msg("Logs endpoint"),
    signal: "logs",
  },
] as const;

type SignalDescriptor = (typeof SIGNALS)[number];
type SignalKey = SignalDescriptor["key"];

const OVERRIDE_LABELS = {
  environment: msg("Set by environment"),
  bootstrap: msg("Set by desktop"),
} as const;

function runningOverride(
  running: ServerObservability | undefined,
  { key, sourceKey, variableKey }: SignalDescriptor,
  resolve: MessageResolver = mSource,
) {
  const url = running?.[key];
  const source = running?.[sourceKey];
  if (url === undefined || (source !== "environment" && source !== "bootstrap")) return undefined;
  return { url, label: resolve(OVERRIDE_LABELS[source]), variable: running?.[variableKey] };
}

type EndpointCheck = { readonly url: string; readonly result: OtlpEndpointCheckResult | null };

const isHttpUrl = (url: string) => /^https?:\/\/./i.test(url);

const isEndpoint = (url: string) => {
  const trimmed = url.trim();
  return trimmed === "" || (isHttpUrl(trimmed) && URL.canParse(trimmed));
};

function endpointStatus(
  url: string,
  check: EndpointCheck | undefined,
  resolve: MessageResolver = mSource,
): { readonly label: string; readonly failed?: boolean } {
  if (url === "") return { label: resolve(msg({ context: "export disabled" })`Off`) };
  if (check?.url !== url) return { label: resolve(msg("Not checked")) };
  const { result } = check;
  if (result === null) return { label: resolve(msg("Checking…")) };
  switch (result._tag) {
    case "Accepted":
      return { label: resolve(msg`Connected in ${{ ms: Math.round(result.latencyMs) }} ms`) };
    case "Rejected":
      return {
        label: resolve(msg`Rejected with HTTP ${{ status: result.status }}`),
        failed: true,
      };
    case "Unreachable":
      return {
        label: result.timedOut ? resolve(msg("Timed out")) : resolve(msg("Unreachable")),
        failed: true,
      };
  }
}

export function TelemetryExportSettings() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (scope.kind !== "environment" || !environment) {
    return (
      <SettingsSection title={gt`OpenTelemetry export`} id="telemetry-export">
        <SettingsScopeNotice inline target="environment">
          {gt`Choose one environment to set where its telemetry goes.`}
        </SettingsScopeNotice>
      </SettingsSection>
    );
  }
  return <TelemetryExportForm key={environment.environmentId} />;
}

function TelemetryExportForm() {
  const messages = useMessages();
  const gt = useGT();
  const { environment } = useSettingsScope();
  const saved = useScopedSettings((settings) => settings.observability);
  const [draft, setDraft] = useState<Partial<typeof saved>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reported, setReported] = useState<ReadonlySet<SignalKey>>(() => new Set());
  const formRef = useRef<HTMLFormElement>(null);
  const environmentId = environment?.environmentId;
  const canEdit = useAtomValue(
    serverEnvironment.checkOtlpEndpoint.permissionAtom(environmentId ?? null),
  );
  const canCheck =
    canEdit && environment?.serverConfig?.environment.capabilities.otlpEndpointCheck === true;
  const running = environment?.serverConfig?.observability;
  const [checks, setChecks] = useState<Partial<Record<SignalKey, EndpointCheck>>>(() =>
    Object.fromEntries(
      SIGNALS.flatMap((descriptor) => {
        const url = runningOverride(running, descriptor, messages)?.url ?? saved[descriptor.key];
        return isHttpUrl(url) ? [[descriptor.key, { url, result: null }]] : [];
      }),
    ),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const checkOtlpEndpoint = useAtomCommand(serverEnvironment.checkOtlpEndpoint);
  const values = { ...saved, ...draft };
  const changedSignals = SIGNALS.filter(({ key }) => values[key].trim() !== saved[key]);
  const changed = changedSignals.length > 0;

  const sendCheck = async (key: SignalKey, signal: OtlpSignal, attempt: EndpointCheck) => {
    if (!environmentId) return;
    const { url } = attempt;
    const response = await checkOtlpEndpoint({ environmentId, input: { signal, url } });
    setChecks((previous) => {
      if (previous[key] !== attempt) return previous;
      const next = { ...previous };
      if (response._tag === "Success") next[key] = { url, result: response.value };
      else delete next[key];
      return next;
    });
  };

  const checkEndpoint = (key: SignalKey, signal: OtlpSignal, url: string) => {
    if (!isHttpUrl(url)) return;
    const attempt = { url, result: null };
    setChecks((previous) => ({ ...previous, [key]: attempt }));
    void sendCheck(key, signal, attempt);
  };

  const sendPendingChecks = useEffectEvent(() => {
    for (const { key, signal } of SIGNALS) {
      const check = checks[key];
      if (check?.result === null) void sendCheck(key, signal, check);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends pending endpoint check requests once the environment can run them
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- State changes only after the response arrives.
    if (canCheck) sendPendingChecks();
  }, [canCheck]);

  return (
    <SettingsSection
      title={gt`OpenTelemetry export`}
      id="telemetry-export"
      description={gt`Sends traces, metrics and logs to an OTLP HTTP receiver. Changes apply when the server restarts. Environment variables win over these settings.`}
    >
      {!canEdit && (
        <p className="mh-set-hint">
          {environment
            ? gt`This connection lacks permission to change settings on ${{ environment: environment.label }}.`
            : gt`This connection lacks permission to change settings on the selected environment.`}
        </p>
      )}
      <form
        ref={formRef}
        noValidate
        className="mh-set-diag-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!environment || saving) return;
          const invalid = changedSignals.filter(({ key }) => !isEndpoint(values[key]));
          const [first] = invalid;
          if (first) {
            setReported(new Set(invalid.map(({ key }) => key)));
            formRef.current?.querySelector<HTMLInputElement>(`#${first.key}`)?.focus();
            return;
          }
          setSaving(true);
          setMessage(null);
          const result = await updateSettings({
            environmentId: environment.environmentId,
            input: {
              patch: {
                observability: Object.fromEntries(
                  changedSignals.map(({ key }) => [key, values[key]]),
                ),
              },
            },
          });
          setSaving(false);
          if (result._tag === "Success") {
            setDraft({});
            setMessage(gt`Saved. Restart the server to apply.`);
          } else {
            setMessage(gt`Not saved. Check the connection and save again.`);
          }
        }}
      >
        {SIGNALS.map((descriptor) => {
          const { key, label, signal } = descriptor;
          const override = runningOverride(running, descriptor, messages);
          const url = override?.url ?? values[key].trim();
          const check = canCheck ? endpointStatus(url, checks[key], messages) : null;
          const invalid = reported.has(key) && !isEndpoint(values[key]);
          const isRunningElsewhere = saved[key] !== (running?.[key] ?? "") || override?.variable;
          return (
            <div key={key} className="mh-set-diag-field">
              <div className="mh-set-diag-field-head">
                <Label id={`${key}-label`} htmlFor={key}>
                  {messages(label)}
                </Label>
                {override || check ? (
                  <span className="mh-set-quiet">
                    {override ? <span>{override.label}</span> : null}
                    {check ? (
                      <span data-failed={check.failed ? "" : undefined}>{check.label}</span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              <div className="mh-set-diag-field-control">
                <Input
                  id={key}
                  type="url"
                  placeholder={`http://localhost:4318/v1/${signal}`}
                  value={values[key]}
                  disabled={saving || !canEdit}
                  aria-invalid={invalid || undefined}
                  aria-describedby={
                    [invalid ? `${key}-error` : null, isRunningElsewhere ? `${key}-running` : null]
                      .filter((id) => id !== null)
                      .join(" ") || undefined
                  }
                  onBlur={() => {
                    if (isEndpoint(values[key])) return;
                    setReported((previous) => new Set(previous).add(key));
                  }}
                  onChange={(event) => {
                    const value = event.target.value;
                    // Clear restored drafts so later saves cannot overwrite another client's changes.
                    setDraft((previous) => {
                      const next = { ...previous, [key]: value };
                      if (value.trim() === saved[key]) delete next[key];
                      return next;
                    });
                    setReported((previous) => {
                      const next = new Set(previous);
                      next.delete(key);
                      return next;
                    });
                    setMessage(null);
                  }}
                />
                {canCheck && (
                  <Button
                    variant="outline"
                    aria-describedby={`${key}-label`}
                    disabled={
                      !isHttpUrl(url) || (checks[key]?.url === url && checks[key].result === null)
                    }
                    onClick={() => void checkEndpoint(key, signal, url)}
                  >
                    <T>Test</T>
                  </Button>
                )}
              </div>
              {invalid ? (
                <p id={`${key}-error`} role="alert" className="mh-set-diag-field-error">
                  <T>
                    Enter an address that starts with http:// or https://, or leave it empty to turn
                    this export off.
                  </T>
                </p>
              ) : null}
              {isRunningElsewhere ? (
                <p id={`${key}-running`} className="mh-set-diag-field-note">
                  {override?.variable ? (
                    running?.[key] ? (
                      <T>
                        Running: <Var>{running[key]}</Var> from{" "}
                        <code className="font-mono">
                          <Var>{override.variable}</Var>
                        </code>
                      </T>
                    ) : (
                      <T>
                        Running: Disabled from{" "}
                        <code className="font-mono">
                          <Var>{override.variable}</Var>
                        </code>
                      </T>
                    )
                  ) : running?.[key] ? (
                    gt`Running: ${{ url: running[key] }}`
                  ) : (
                    gt`Running: Disabled`
                  )}
                </p>
              ) : null}
            </div>
          );
        })}
        <div className="mh-set-diag-form-end">
          <p role="status">{message}</p>
          <Button
            variant="outline"
            disabled={!changed || saving || !canEdit}
            onClick={() => {
              setDraft({});
              setReported(new Set());
              setMessage(null);
              if (!canCheck) return;
              for (const descriptor of SIGNALS) {
                const { key, signal } = descriptor;
                if (runningOverride(running, descriptor, messages)) continue;
                if (checks[key]?.url !== saved[key]) checkEndpoint(key, signal, saved[key]);
              }
            }}
          >
            <T>Discard</T>
          </Button>
          <Button type="submit" disabled={!changed || saving || !canEdit}>
            {saving ? gt`Saving…` : gt`Save`}
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}
