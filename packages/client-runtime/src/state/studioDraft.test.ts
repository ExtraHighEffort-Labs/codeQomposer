import { type ChatAttachment, ProjectId, type ProjectRole } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  canPostToStudio,
  type StudioAttempt,
  studioPost,
  type StudioSentFile,
} from "./studioDraft.ts";

const projectId = ProjectId.make("project");
const attachment = (id: string): ChatAttachment => ({
  type: "image",
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 3,
});
const file = (draftId: string, upload: string): StudioSentFile => ({
  draftId,
  attachment: attachment(upload),
});

it("keeps a retry's ID when only its uploads were renewed, and gives other files a new one", () => {
  let ids = 0;
  const send = (files: readonly StudioSentFile[], attempt?: StudioAttempt) =>
    studioPost({
      projectId,
      draft: { text: " ", notes: [], attempt },
      targetRoleId: "lead-dev",
      files,
      newId: () => `request-${++ids}`,
    });
  const first = send([file("shot", "pending-1")]);
  expect(first.input).toEqual({
    projectId,
    requestId: "request-1",
    text: "",
    targetRoleId: "lead-dev",
    attachments: [attachment("pending-1")],
  });

  const renewed = send([file("shot", "pending-2")], first.attempt);
  expect(renewed.input.requestId).toBe("request-1");
  expect(renewed.input.attachments).toEqual([attachment("pending-2")]);

  const more = send([file("shot", "pending-2"), file("log", "pending-3")], first.attempt);
  expect(more.input.requestId).toBe("request-2");
  expect(send([], first.attempt).input).not.toHaveProperty("attachments");
});

it.each([
  { text: "", files: false, sends: false },
  { text: "", files: true, sends: true },
  { text: "@Lead Dev", files: false, sends: false },
  { text: "@Lead Dev", files: true, sends: true },
  // Files must not carry a message past a name that reaches nobody.
  { text: "@Nobody", files: true, sends: false },
])("sends “$text” with files $files: $sends", ({ text, files, sends }) => {
  const lead = {
    id: "lead-dev",
    slug: "lead-dev",
    name: "Lead Dev",
    projectId,
    permissionMode: "auto",
    archived: false,
  } as ProjectRole;
  expect(canPostToStudio([lead], text, undefined, files)).toBe(sends);
});
