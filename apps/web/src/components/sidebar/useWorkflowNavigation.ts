import { useAtomValue } from "@effect/atom-react";
import { workflowAttention } from "@t3tools/client-runtime/workflows";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { n, part, plural, useGT } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useSidebar } from "../ui/sidebar";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";

export function useWorkflowNavigation(visible: boolean) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const current = useLocation({ select: ({ pathname }) => /^\/workflows\/?$/.test(pathname) });
  const enabled = useWorkflowEnvironmentIds();
  const readable = useEnvironmentsWithScope(
    visible ? enabled.map((environmentId) => ({ environmentId })) : [],
    AuthOrchestrationReadScope,
  );
  const live = useAtomValue(serverEnvironment.workflowsLiveAcross(JSON.stringify([...readable])));
  const { count, environmentId, queue } = workflowAttention(
    live.flatMap(({ environmentId, result }) =>
      result._tag === "Success" ? [{ environmentId, snapshot: result.value }] : [],
    ),
  );
  const label = gt`Workflows`;
  const tooltip = count
    ? gt`Workflows · ${plural(
        { count },
        {
          one: part`${n} run needs attention`,
          other: part`${n} runs need attention`,
        },
      )}`
    : label;
  const open = () => {
    if (isMobile) setOpenMobile(false);
    const target = environmentId ?? (readable.size < enabled.length ? [...readable][0] : null);
    void navigate({
      to: "/workflows",
      search: target == null ? {} : { env: target, ...(queue ? { view: "queue" as const } : {}) },
    });
  };
  return { label, current, badge: count > 99 ? "99+" : count, tooltip, open };
}
