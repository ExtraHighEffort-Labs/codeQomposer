import type { RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

/** The title the server gives this warning, which is how its row is told apart. */
export const DESIGN_FILES_CHANGED_TITLE = "Files changed while designing";

/** The server's warning on a Design turn after which project files were different. */
export function DesignFilesChangedNotice({
  message,
  runId,
  onShowChanges,
}: {
  readonly message: string;
  readonly runId: RunId | null;
  readonly onShowChanges: ((runId: RunId) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <Alert variant="warning" role="note" data-v2-item-type="system_notice">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>{gt`Files changed while designing`}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
      {runId !== null && onShowChanges ? (
        <AlertAction>
          <Button size="xs" variant="outline" onClick={() => onShowChanges(runId)}>
            {gt`Show the changes`}
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
