import { T } from "gt-react";

/** What stays on this computer and what leaves it. */
export function PrivacyFacts() {
  return (
    <div className="mh-set-general-privacy-box">
      <dl className="mh-set-general-privacy">
        <dt>
          <T>On this computer</T>
        </dt>
        <dd>
          <T>
            codeQomposer keeps conversations, plans, checks and reviews in the app profile, and
            drafts in local browser storage. Tasks work on the repository you open.
          </T>
        </dd>
        <dt>
          <T>Sent to providers</T>
        </dt>
        <dd>
          <p>
            <T>
              Sending a prompt or asking for AI advice sends the relevant instructions and evidence
              through the provider you selected. Agent readiness checks use CLI metadata.
            </T>
          </p>
          <p>
            <T>Provider connections, optional remote access and commands can use the network.</T>
          </p>
        </dd>
        <dt>
          <T>Usage analytics</T>
        </dt>
        <dd>
          <p>
            <T>
              Off by default. This build has no default analytics receiver and uploads no crash
              reports by itself.
            </T>
          </p>
          <p>
            <T>
              Sending usage events needs three server settings:{" "}
              <code>T3CODE_TELEMETRY_ENABLED=true</code>, <code>T3CODE_TELEMETRY_HOST</code> and{" "}
              <code>T3CODE_TELEMETRY_KEY</code>. Unset the first or set it to false, then restart,
              to stop sending.
            </T>
          </p>
        </dd>
        <dt>
          <T>Logs and traces</T>
        </dt>
        <dd>
          <T>
            Local logs may include paths or task details. You can inspect or clear optional
            OpenTelemetry destinations in Settings, under Diagnostics. Server environment variables
            can override them.
          </T>
        </dd>
        <dt>
          <T>Diagnostic file</T>
        </dt>
        <dd>
          <T>
            In About, you can preview and save a limited diagnostic file. codeQomposer does not
            upload it. Share it yourself, and only after reading it.
          </T>
        </dd>
      </dl>
    </div>
  );
}

/** The same facts, folded, where a page has other work to do. */
export function BetaPrivacy() {
  return (
    <details className="mh-privacy mh-disclosure min-w-0">
      <summary>
        <T>Privacy and data</T>
      </summary>
      <PrivacyFacts />
    </details>
  );
}
