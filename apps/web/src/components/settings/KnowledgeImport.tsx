import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  isKnowledgeRootPath,
  type KnowledgeImportResult,
  type ProjectId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { FolderInputIcon } from "lucide-react";
import { useState } from "react";

import { useAddProjectMachines } from "../../hooks/useAddProjectTargets";
import { readLocalApi } from "../../localApi";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { knowledgeEnvironment } from "../../state/knowledge";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveProjectPickerTarget } from "../../wslPaths";
import { machineOfPlace } from "../ProjectFolderPicker.logic";
import { Button } from "../ui/button";
import { FolderBrowser } from "./KnowledgeVaultRoots";

export function KnowledgeImport({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const canImport = useAtomValue(knowledgeEnvironment.importVault.permissionAtom(environmentId));
  const importVault = useAtomCommand(knowledgeEnvironment.importVault, { reportFailure: false });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const place = machineOfPlace(useAddProjectMachines(), environmentId)?.place;
  const [source, setSource] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "picking" | "browsing" | "importing" | "failed">(
    "idle",
  );
  const [result, setResult] = useState<KnowledgeImportResult | null>(null);

  const pick = async () => {
    setResult(null);
    setStatus("picking");
    const primary = environmentId === primaryEnvironmentId;
    try {
      if (place && window.desktopBridge && (primary || place.desktopInstanceId !== null)) {
        const wslConfiguration =
          primary && place.platform === "Linux" ? await window.desktopBridge.getWslState() : null;
        const targetEnvironmentId = resolveProjectPickerTarget({
          browseEnvironmentId: environmentId,
          primaryEnvironmentId,
          desktopInstanceId: place.desktopInstanceId,
          wslConfiguration,
        });
        return await readLocalApi()?.dialogs.pickFolder(
          targetEnvironmentId ? { targetEnvironmentId } : {},
        );
      }
    } catch {
      return undefined;
    }
    return undefined;
  };

  const browse = async () => {
    const picked = await pick();
    if (picked === undefined || (picked !== null && !isKnowledgeRootPath(picked))) {
      setStatus("browsing");
      return;
    }
    setSource(picked);
    setStatus("idle");
  };

  const submit = async () => {
    if (!source || !canImport || status === "importing") return;
    setStatus("importing");
    const response = await importVault({ environmentId, input: { projectId, source } });
    if (response._tag === "Success") {
      setResult(response.value);
      setStatus("idle");
      setSource(null);
    } else {
      setStatus("failed");
    }
  };

  if (!canImport) {
    return (
      <p className="text-muted-foreground">
        <T>Import requires permission to read and write files and manage this project.</T>
      </p>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      {status === "browsing" ? (
        <FolderBrowser
          environmentId={environmentId}
          initialPath=""
          choose={(path) => {
            setSource(path);
            setStatus("idle");
          }}
        />
      ) : source ? (
        <p dir="ltr" className="font-mono wrap-anywhere">
          {source}
        </p>
      ) : (
        <div>
          <Button
            type="button"
            size="compact"
            variant="outline"
            disabled={status === "picking"}
            onClick={() => void browse()}
          >
            <FolderInputIcon aria-hidden />
            <T>Import from Obsidian or Markdown</T>
          </Button>
        </div>
      )}
      {source || status === "browsing" ? (
        <>
          <p className="text-muted-foreground">
            <T>
              Copy Markdown notes into this project’s built-in vault. The original files stay
              separate.
            </T>
          </p>
          <div className="flex flex-wrap gap-2">
            {source && (
              <Button
                type="button"
                size="compact"
                disabled={status === "importing"}
                onClick={() => void submit()}
              >
                {status === "importing" ? gt`Importing…` : gt`Import notes`}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="compact"
              disabled={status === "importing"}
              onClick={() => {
                setSource(null);
                setStatus("idle");
              }}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </>
      ) : null}
      {status === "failed" && (
        <p role="alert" className="text-destructive">
          <T>Couldn’t import notes. Check the source folder and project access.</T>
        </p>
      )}
      {result && (
        <div role="status" className="text-muted-foreground">
          {gt`Imported ${{ count: result.imported }} · Skipped ${{ skipped: result.skipped }}`}
          {result.truncated && (
            <p>
              <T>Import limit reached. Choose a smaller folder to bring in the remaining notes.</T>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
