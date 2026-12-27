import type { DesktopFirstLightReview, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { FirstLightMaintenance } from "./FirstLightMaintenance";
import { FirstLightShell } from "./FirstLightShell";
import { useFirstLightInfo } from "./useFirstLightInfo";
import { useLocalProfile } from "./useLocalProfile";
import { useRestartReadiness } from "./useRestartReadiness";

type Mode = "update" | "rollback";
type PendingReview = { mode: Mode; build: DesktopFirstLightReview };

export default function FirstLightBuildControls({
  environmentId,
}: {
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const info = useFirstLightInfo();
  const primary = usePrimaryEnvironmentId();
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<PendingReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!info || primary !== environmentId) return null;
  const inspect = async (mode: Mode) => {
    if (reading || review) return;
    setReading(true);
    setProblem(null);
    try {
      const build = await window.desktopBridge?.reviewFirstLightBuild?.(mode);
      if (build) setReview({ mode, build });
    } catch {
      setProblem(
        mode === "update"
          ? gt`Choose a newer codeQomposer Setup beside its SHA256SUMS.txt file.`
          : gt`No previous verified installer is available on this PC.`,
      );
    }
    setReading(false);
  };
  return (
    <>
      <SettingsRow
        title={gt`codeQomposer Setup ${{ version: info.current }}`}
        description={gt`Install a build you downloaded yourself, or return to an earlier build kept on this PC.`}
        control={
          <div className="mh-set-general-actions">
            <Button
              variant="outline"
              size="sm"
              disabled={reading}
              onClick={() => void inspect("update")}
            >
              {gt`Review update`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={reading}
              onClick={() => void inspect("rollback")}
            >
              {gt`Roll back`}
            </Button>
          </div>
        }
      >
        {reading ? <span role="status">{gt`Checking the installer…`}</span> : null}
        {problem ? <span role="alert">{problem}</span> : null}
      </SettingsRow>
      {review ? (
        <BuildReview
          environmentId={environmentId}
          review={review}
          close={(message) => {
            setReview(null);
            setProblem(message ?? null);
          }}
        />
      ) : null}
    </>
  );
}

function BuildReview({
  environmentId,
  review: { mode, build },
  close,
}: {
  environmentId: EnvironmentId;
  review: PendingReview;
  close: (message?: string) => void;
}) {
  const gt = useGT();
  const { ready, profile, activeRuns } = useLocalProfile(environmentId);
  const readiness = useRestartReadiness(environmentId);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = () => {
    if (!busy) close();
  };
  const restart = async () => {
    if (busy || !ready || readiness.problem) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await readiness.check())) {
        setError(gt`Work changed during the review. Wait for it to finish and try again.`);
        setBusy(false);
        return;
      }
      const token = await window.desktopBridge?.prepareFirstLightBuild?.(build.id);
      if (!dialog.current?.open) return;
      if (token && !(await readiness.check())) {
        close(gt`Work changed during the review. Wait for it to finish and try again.`);
        return;
      }
      if (
        !token ||
        !dialog.current?.open ||
        !(await window.desktopBridge?.applyFirstLightBuild?.(token))
      )
        close(gt`The restart was cancelled. Review the build again to retry.`);
    } catch {
      close(gt`Setup could not start. Check the installer and review the build again.`);
    }
  };
  return (
    <dialog
      ref={(element) => {
        dialog.current = element;
        if (element && !element.open) element.showModal();
      }}
      data-first-light-review=""
      aria-label={mode === "update" ? gt`Review update` : gt`Roll back`}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <FirstLightShell step={mode === "update" ? 4 : 5} onClose={cancel} busy={busy}>
        <FirstLightMaintenance
          mode={mode}
          review={build}
          profile={profile}
          activeRuns={activeRuns}
          draftsSaved={readiness.draftsSaved}
          problem={
            readiness.problem ??
            (!ready ? gt`Waiting for your local workspace to finish loading.` : null)
          }
          busy={busy}
          onCancel={cancel}
          onConfirm={() => void restart()}
        />
        {error ? (
          <span role="alert" data-first-light-error="">
            {error}
          </span>
        ) : null}
      </FirstLightShell>
    </dialog>
  );
}
