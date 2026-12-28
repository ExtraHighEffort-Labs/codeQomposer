import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";

export function TicketThreadLink({
  environmentId,
  threadId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <Button
      size="compact"
      variant="outline"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
        })
      }
    >
      {children}
      <ArrowUpRightIcon aria-hidden="true" />
    </Button>
  );
}
