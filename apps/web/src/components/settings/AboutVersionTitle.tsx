import {
  myHarnessReleaseName,
  myHarnessVersionName,
  reportedVersion,
} from "@t3tools/shared/releaseResource";
import { CheckIcon, CopyIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { APP_VERSION, APP_STAGE_LABEL } from "../../branding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { HarnessMark } from "../HarnessMark";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

import "./AboutBuild.css";

const BUILD_COMMIT: string | undefined = import.meta.env.VITE_MYHARNESS_BUILD_COMMIT;

/** The product, its release and the exact build, with a way to copy the build. */
export function AboutVersionTitle() {
  const gt = useGT();
  const messages = useMessages();
  const release = myHarnessReleaseName(APP_VERSION);
  // A source build's number is upstream T3 Code's, so it is shown as the base, not as ours.
  const sourceBuild = myHarnessVersionName(APP_VERSION) === undefined;
  const heading = release ?? (sourceBuild ? gt`Development build` : APP_STAGE_LABEL);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    target: {
      target: "version",
      unavailableMessage: msg("Clipboard API is unavailable while copying version."),
      failureMessage: msg("Failed to copy version to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy version`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });

  return (
    <div data-cq-about-build="">
      <div data-cq-about-brand="">
        <HarnessMark />
        <h2>codeQomposer</h2>
      </div>
      <div data-cq-about-version="">
        {heading ? <strong>{heading}</strong> : null}
        <p>
          {sourceBuild
            ? BUILD_COMMIT
              ? gt`Based on T3 Code ${{ version: APP_VERSION }}, build ${{ build: BUILD_COMMIT }}`
              : gt`Based on T3 Code ${{ version: APP_VERSION }}`
            : BUILD_COMMIT
              ? gt`Version ${{ version: APP_VERSION }}, build ${{ build: BUILD_COMMIT }}`
              : gt`Version ${{ version: APP_VERSION }}`}
        </p>
      </div>
      <div>
        <Button
          size="sm"
          variant="outline"
          aria-label={sourceBuild ? undefined : gt`Copy version ${{ version: APP_VERSION }}`}
          onClick={() => {
            const version = reportedVersion(APP_VERSION);
            copyToClipboard(BUILD_COMMIT ? `${version} (${BUILD_COMMIT})` : version, undefined);
          }}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          <T>Copy version</T>
        </Button>
      </div>
    </div>
  );
}
