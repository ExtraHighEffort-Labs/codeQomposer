import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type UsageScope } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Suspense, useState } from "react";
import { ArrowRightIcon } from "lucide-react";

import { useProject, useThreadShell } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { readUsage, type UsageRead } from "../../state/usageReport";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openWorkTarget } from "../project/openWorkTarget";
import { ProjectSymbol } from "../sidebar/ProjectSymbol";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { closeUsageDialog, usageDialogAtom, type UsageDialogRequest } from "./usageDialogState";
import { ThreadUsageSummary, UsageReport } from "./UsageReport";

const scopeKey = (environmentId: string, scope: UsageScope) =>
  `${environmentId}:${scope.kind}:${"threadId" in scope ? scope.threadId : ""}:${"projectId" in scope ? scope.projectId : ""}`;

/** The usage report opened from a conversation's menu, a result or the project overview. */
export function UsageDialogHost() {
  const request = useAtomValue(usageDialogAtom);
  if (request === null) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeUsageDialog();
      }}
    >
      <UsageDialog key={scopeKey(request.environmentId, request.scope)} request={request} />
    </Dialog>
  );
}

function UsageDialog({ request }: { request: UsageDialogRequest }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, scope } = request;
  // A conversation's report can widen to its project's. Each is read once, when first shown.
  const thread = useThreadShell(
    scope.kind === "thread" ? scopeThreadRef(environmentId, scope.threadId) : null,
  );
  const project = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const [projectRead, setProjectRead] = useState<Promise<UsageRead> | null>(null);
  const [widened, setWidened] = useState(false);
  const [showSummary, setShowSummary] = useState(request.startWithSummary === true);
  const environment = useEnvironmentIdentities().find(
    (entry) => entry.environmentId === environmentId,
  );
  const wide = widened && project !== null && projectRead !== null;
  const shown: UsageScope = wide ? { kind: "project", projectId: project.id } : scope;
  if (showSummary && scope.kind === "thread") {
    return (
      <DialogPopup bottomStickOnMobile={false} className="max-w-[25.625rem]">
        <div className="cq-conversation-details">
          <header>
            {project && <ProjectSymbol project={project} size={28} />}
            <div>
              <DialogTitle>{gt`Thread usage`}</DialogTitle>
              <DialogDescription>{request.title}</DialogDescription>
            </div>
          </header>
          <Suspense fallback={<p role="status">{gt`Reading usage…`}</p>}>
            <ThreadUsageSummary
              read={request.read}
              environmentId={environmentId}
              context={[project?.title, environment?.label ?? environmentId]
                .filter(Boolean)
                .join(" · ")}
            />
          </Suspense>
          <button type="button" onClick={() => setShowSummary(false)}>
            {gt`Show details`} <ArrowRightIcon size={16} aria-hidden />
          </button>
        </div>
      </DialogPopup>
    );
  }
  return (
    <DialogPopup className="max-w-7xl">
      <DialogHeader>
        <div className="mh-page-head mh-usage-dialog-head">
          <div className="mh-page-title">
            <DialogTitle>
              <span className="mh-page-eyebrow">{gt`Usage and timing`}</span>
            </DialogTitle>
            <DialogDescription>
              <span className="mh-page-heading">{wide ? project.title : request.title}</span>
            </DialogDescription>
          </div>
          {scope.kind === "thread" && project !== null ? (
            <ToggleGroup
              aria-label={gt`Usage and timing`}
              value={[wide ? "project" : "thread"]}
              onValueChange={([next]) => {
                if (next === undefined) return;
                if (next === "project" && projectRead === null)
                  setProjectRead(
                    readUsage(environmentId, { kind: "project", projectId: project.id }),
                  );
                setWidened(next === "project");
              }}
            >
              <ToggleGroupItem value="thread">{gt`Conversation`}</ToggleGroupItem>
              <ToggleGroupItem value="project">{gt`Project`}</ToggleGroupItem>
            </ToggleGroup>
          ) : null}
        </div>
      </DialogHeader>
      <DialogPanel>
        <UsageReport
          key={scopeKey(environmentId, shown)}
          environmentId={environmentId}
          scope={shown}
          read={wide ? projectRead : request.read}
          focusApprovalId={request.focusApprovalId}
          onOpenResult={(target) => {
            closeUsageDialog();
            void openWorkTarget({ environmentId, id: ThreadId.make(target.threadId) }, (ref) =>
              navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
              }),
            );
          }}
        />
      </DialogPanel>
    </DialogPopup>
  );
}
