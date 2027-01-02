import { ProjectId, type ProjectRole, resolveStudioRecipient } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { studioComposerNotice } from "./studioComposerLayout.ts";

const role = (slug: string, name: string) =>
  ({
    id: slug,
    slug,
    name,
    projectId: ProjectId.make("project"),
    permissionMode: "auto",
    archived: false,
  }) as ProjectRole;
const roles = [role("lead-dev", "Lead Dev"), role("ui-designer", "UI Designer")];

// The one row hides who answers once someone types, so a message must never go astray unseen.
it.each([
  { says: null, text: "Ship it" },
  { says: null, text: "@UI Designer draw it" },
  { says: "route", text: "Draw it", chosen: "ui-designer" },
  { says: "route", text: "", chosen: "ui-designer" },
  { says: null, text: "@Lead Dev ship it", chosen: "ui-designer" },
  { says: "route", text: "Ship it", running: true },
  { says: "problem", text: "@Nobody ship it", problem: true },
  { says: "failed", text: "Ship it", failed: true, running: true },
])(
  "says $says above “$text” for $chosen",
  ({ says, text, chosen, running = false, problem = false, failed = false }) => {
    const sent = resolveStudioRecipient(roles, `${text}\n.`, chosen);
    const recipient = "role" in sent ? sent.role : null;
    expect(studioComposerNotice({ failed, problem, running, roles, text, recipient })).toBe(says);
  },
);
